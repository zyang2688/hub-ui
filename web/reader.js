// 由 launcher.mjs 注入（defer），在 path-links.js 之后执行。
// 阅读视图：把终端里正在跑的这个 Claude 会话排成 Claude App 那样的聊天界面。
// 内容来自 Claude Code 自己的对话记录（见 transcript.mjs），不是从终端画面猜的；底部输入框发的话粘贴进同一个终端再按回车，
// 和在终端里打字一样。权限确认、选项菜单这些只有终端里有，遇到时提示切回终端。
// 顶栏的按钮在“阅读”和“终端”之间切换，记在本机，下次打开还是上次的样子。
// 手机上铺满标签栏下面；电脑上只盖住 Shell 那一块，左边的会话列表、文件照常用。
(function () {
  'use strict';

  var L = window.__cloudcliLocal;
  if (!L || !L.ui || !L.eachTerminal || !L.ui.pageTabKey) { return; }
  var ui = L.ui;
  var el = ui.el;

  var STORE = 'local-reader';
  var BUSY_POLL_MS = 1000;
  var IDLE_POLL_MS = 2500;
  var PAGE = 150; // 一次显示多少条，往上翻再多显示
  var PENDING_MS = 30000; // 发出去这么久还没出现在记录里，提示去终端看看
  var STOP = /[‘-‟…⺀-鿿가-힯豈-﫿︰-﹏＀-￯]/; // 网址到这些字就结束（同 path-links.js）
  var touch = window.matchMedia('(any-pointer: coarse)');

  var ICONS = {
    up: '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/>',
    terminal: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
    down: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
    chevron: '<path d="m9 18 6-6-6-6"/>',
    copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    tool: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z"/>',
    server: '<rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6 6h.01"/><path d="M6 18h.01"/>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    shell: '<path d="m7 15 3-3-3-3"/><path d="M13 15h4"/><rect x="3" y="4" width="18" height="16" rx="2"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
    pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20"/>',
    list: '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
    agent: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    sidebar: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 4v5h-5"/>',
    play: '<path d="M7 5v14l11-7z" fill="currentColor" stroke="none"/>',
    back: '<path d="m15 18-6-6 6-6"/>',
    panel: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/>',
    now: '<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>',
    todo: '<path d="m3 6 1.5 1.5L7 5"/><path d="m3 13 1.5 1.5L7 12"/><path d="M11 6.5h10"/><path d="M11 13.5h10"/><path d="M4 20h.01"/><path d="M11 20h10"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
    quote: '<path d="M10 7H5v6h4c0 2-1 3.5-3 4"/><path d="M20 7h-5v6h4c0 2-1 3.5-3 4"/>',
    layers: '<path d="m12 2 9 5-9 5-9-5z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/>',
    task: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
    peer: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M8 12h.01"/><path d="M12 12h.01"/><path d="M16 12h.01"/>',
  };
  function svg(name, size) {
    var node = document.createElement('span');
    node.className = 'lr-icon';
    node.innerHTML = '<svg viewBox="0 0 24 24" width="' + (size || 18) + '" height="' + (size || 18) + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[name] + '</svg>';
    return node;
  }

  function toolIcon(name) {
    if (name === 'Bash' || name === 'BashOutput' || name === 'KillShell') { return 'shell'; }
    if (name === 'Read') { return 'file'; }
    if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name)) { return 'pen'; }
    if (name === 'Grep' || name === 'Glob' || name === 'ToolSearch') { return 'search'; }
    if (name === 'WebFetch' || name === 'WebSearch') { return 'globe'; }
    if (name === 'TodoWrite') { return 'list'; }
    if (name === 'Agent' || name === 'Task') { return 'agent'; }
    return 'tool';
  }

  // ---------- 状态 ----------
  var view = {
    open: false, // 用户选了阅读视图
    shown: false, // 现在真的显示着（主页、编辑器打开时先藏起来）
    key: null, session: null, // 正在看的标签、会话
    epoch: null, rev: 0,
    items: new Map(), order: [], queue: [],
    status: null, waitingFor: null, live: false, empty: false, truncated: false,
    limit: PAGE,
    firstId: null, // 显示出来的第一条
    pending: [], // 发出去还没出现在记录里的 { text, at }
    timer: null, asking: false, failed: false, ask: 0,
    follow: true, // 停在最底下：有新内容就跟着往下走。往上翻了就不跟，翻回底部再跟
  };
  var lastScrollTop = 0;
  var lastHeight = 0;
  var adopted = false; // 刚按 uid 接上重新读过的记录，见 adopt
  var toggledAt = 0; // 刚点开、收起工具调用：这时内容变高不算新内容
  var extraSignature = '';
  var placed = '';
  var nodes = new Map(); // 消息 ID -> { rev, node }
  var root = null;
  var parts = {};

  try { view.open = localStorage.getItem(STORE) === 'reading'; } catch (e) { /* 无痕模式 */ }
  // 启动遮罩（见 ui.js）：要用阅读视图的话，等它第一次读到内容再露出页面，免得先看到终端
  if (view.open && L.bootWait) { L.bootWait('reader'); }
  function bootReady() { if (L.bootReady) { L.bootReady('reader'); } }

  // ---------- Markdown ----------
  var libs = { state: 'idle', marked: null, purify: null, waiting: [] };

  // 别处（搜索窗口）也用 renderItem：库没好时先加载，好了再叫它重画
  function whenLibs(run) { if (libs.state === 'ready') { return; } libs.waiting.push(run); loadLibs(); }

  function loadLibs() {
    if (libs.state !== 'idle') { return; }
    libs.state = 'loading';
    var left = 2;
    function done() {
      left -= 1;
      if (left) { return; }
      if (!window.marked || !window.DOMPurify) { libs.state = 'failed'; return; }
      libs.marked = window.marked;
      libs.purify = window.DOMPurify;
      libs.marked.use({ gfm: true, breaks: false, renderer: { html: function (token) { return escapeHtml(typeof token === 'string' ? token : token.text || ''); } } });
      libs.state = 'ready';
      nodes.forEach(function (entry) { entry.rev = -1; }); // 文字用 Markdown 重新排一遍
      render();
      libs.waiting.splice(0).forEach(function (run) { run(); });
    }
    ['/__local/vendor/marked.js', '/__local/vendor/purify.js'].forEach(function (src) {
      var script = document.createElement('script');
      script.src = src;
      script.onload = done;
      script.onerror = function () { libs.state = 'failed'; };
      document.head.appendChild(script);
    });
  }

  function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; });
  }

  // 行内代码里的路径：和终端一样，先问服务端这段文字里哪几段是真实存在的文件（/__local/paths/find），
  // 只把那几段标出来。以前凡是带 / 或扩展名的都整段加下划线，命令也被当成了路径。
  var pathCache = new Map(); // 项目 + 文字 -> Promise<[{ start, end, path }]>
  var pathQueue = [];
  var pathActive = 0;

  function findPathsIn(text) {
    var project = ui.currentProject && ui.currentProject();
    if (!project) { return Promise.resolve([]); }
    var key = project.projectId + '\n' + text;
    if (!pathCache.has(key)) {
      if (pathCache.size > 2000) { pathCache.clear(); }
      pathCache.set(key, new Promise(function (resolve) {
        pathQueue.push({ text: text, projectId: project.projectId, resolve: resolve });
        pumpPaths();
      }));
    }
    return pathCache.get(key);
  }

  function pumpPaths() {
    while (pathActive < 3 && pathQueue.length) {
      var job = pathQueue.shift();
      pathActive += 1;
      ui.send('POST', '/__local/paths/find', { projectId: job.projectId, rows: [{ text: job.text, joins: false }], target: 0 })
        .then(function (result) { return result.ok && result.body && Array.isArray(result.body.paths) ? result.body.paths : []; },
          function () { return []; })
        .then(job.resolve)
        .finally(function () { pathActive -= 1; pumpPaths(); });
    }
  }

  function markPaths(code) {
    var text = code.textContent;
    if (text.length > 400 || !/[\/~]|\.[A-Za-z0-9]{1,10}\b/.test(text)) { return; }
    findPathsIn(text).then(function (found) {
      if (!found.length || !code.isConnected || code.textContent !== text || code.querySelector('.lr-path')) { return; }
      var parts = [];
      var at = 0;
      found.slice().sort(function (a, b) { return a.start - b.start; }).forEach(function (item) {
        if (item.start < at || item.end > text.length) { return; }
        if (item.start > at) { parts.push(document.createTextNode(text.slice(at, item.start))); }
        parts.push(el('span', { class: 'lr-path', title: item.path, text: text.slice(item.start, item.end) }));
        at = item.end;
      });
      if (!parts.length) { return; }
      if (at < text.length) { parts.push(document.createTextNode(text.slice(at))); }
      code.replaceChildren.apply(code, parts);
    });
  }

  // 工具、任务详情里的命令和输出：一行一行认，标出真实存在的文件，点了和终端里点路径一样。
  // 展开时才认；一行的结果记着，任务输出每秒重画时直接用。
  var lineCache = new Map(); // 项目 + 一行文字 -> [{ start, end, path }]
  var PATHISH = /[\/~]|[\w-]\.[A-Za-z0-9]{1,10}\b/;
  function linkPaths(node) {
    var project = ui.currentProject && ui.currentProject();
    var text = node.textContent;
    if (!project || !text || node.childElementCount) { return; }
    var at = 0;
    var lines = text.split('\n').map(function (line) { var item = { text: line, start: at }; at += line.length + 1; return item; })
      .filter(function (line) { return line.text.length <= 1000 && PATHISH.test(line.text); }).slice(-400);
    if (!lines.length) { return; }
    function key(line) { return project.projectId + '\n' + line.text; }
    function paint() {
      if (node.childElementCount || node.textContent !== text) { return; }
      var out = [];
      var from = 0;
      lines.forEach(function (line) {
        (lineCache.get(key(line)) || []).slice().sort(function (a, b) { return a.start - b.start; }).forEach(function (item) {
          var start = line.start + item.start;
          if (start < from || item.end > line.text.length) { return; }
          if (start > from) { out.push(document.createTextNode(text.slice(from, start))); }
          out.push(el('span', { class: 'lr-path', title: item.path, 'data-path': item.path, text: text.slice(start, line.start + item.end) }));
          from = line.start + item.end;
        });
      });
      if (!out.length) { return; }
      out.push(document.createTextNode(text.slice(from)));
      node.replaceChildren.apply(node, out);
    }
    var missing = lines.map(function (line) { return line.text; }).filter(function (line, index, all) { return !lineCache.has(project.projectId + '\n' + line) && all.indexOf(line) === index; });
    if (!missing.length) { paint(); return; }
    var jobs = [];
    for (var i = 0; i < missing.length; i += 50) { jobs.push(missing.slice(i, i + 50)); }
    (function next() {
      var job = jobs.shift();
      if (!job) { paint(); return; }
      ui.send('POST', '/__local/paths/lines', { projectId: project.projectId, lines: job }).then(function (result) {
        if (!result.ok || !result.body || !Array.isArray(result.body.lines)) { return; }
        if (lineCache.size > 8000) { lineCache.clear(); }
        job.forEach(function (line, index) { lineCache.set(project.projectId + '\n' + line, result.body.lines[index] || []); });
        next();
      }, function () { /* 没认出来就当普通文字 */ });
    })();
  }

  // 展开时才认里面的路径
  function linkWhenOpen(details) {
    function run() { if (details.open) { details.querySelectorAll('.lr-io-text, .lr-tool-body > .lr-pre').forEach(linkPaths); } }
    details.addEventListener('toggle', run);
    setTimeout(run, 0); // 重画时本来就是展开的
    return details;
  }

  function markdown(text) {
    var box = el('div', { class: 'lr-md' });
    if (libs.state !== 'ready') {
      box.classList.add('lr-plain');
      box.textContent = text;
      return box;
    }
    box.innerHTML = libs.purify.sanitize(libs.marked.parse(text), { USE_PROFILE: { html: true } });
    box.querySelectorAll('a[href]').forEach(fixLink);
    box.querySelectorAll('pre').forEach(function (pre) {
      var wrap = el('div', { class: 'lr-code' });
      pre.parentNode.insertBefore(wrap, pre);
      var code = pre.querySelector('code');
      var language = code && /language-([\w+#-]+)/.exec(code.className);
      wrap.appendChild(el('div', { class: 'lr-code-bar' }, [
        el('span', { text: language ? language[1] : '' }),
        el('button', { type: 'button', class: 'lr-code-copy', 'aria-label': '复制代码', onclick: function () { copy(pre.textContent); } }, [svg('copy', 14), el('span', { text: '复制' })]),
      ]));
      wrap.appendChild(pre);
    });
    box.querySelectorAll('code').forEach(function (code) {
      if (!code.closest('pre')) { markPaths(code); }
      markRunnable(code);
    });
    box.querySelectorAll('table').forEach(function (table) {
      var wrap = el('div', { class: 'lr-table' });
      table.parentNode.insertBefore(wrap, table);
      wrap.appendChild(table);
    });
    return box;
  }

  // 以 ! 开头的命令（Claude 让你自己跑的那种）：旁边放个按钮，点了在右边侧栏的终端里运行。
  // 代码块里是多行的，每行的 ! 去掉后整段发过去。
  function runnableText(code) {
    var text = code.textContent.replace(/\s+$/, '');
    if (!/^\s*!\s*\S/.test(text)) { return null; }
    return text.split('\n').map(function (line) { return line.replace(/^\s*!\s?/, ''); }).join('\n').trim();
  }

  function markRunnable(code) {
    var command = runnableText(code);
    if (!command || !L.side) { return; }
    var button = el('button', {
      type: 'button', class: 'lr-run', title: '在右边的终端里运行：' + command, 'aria-label': '在终端里运行',
      onclick: function (event) { event.preventDefault(); event.stopPropagation(); L.side.run(command); },
    }, [svg('play', 11), el('span', { text: '运行' })]);
    var pre = code.closest('pre');
    var bar = pre && pre.parentNode && pre.parentNode.querySelector('.lr-code-bar');
    if (bar) { bar.insertBefore(button, bar.querySelector('.lr-code-copy')); } else { code.after(button); }
  }

  // marked 认网址时也会把“）换成……”连进去；链接到中文标点、中文为止，后面的放回正文。
  function fixLink(link) {
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    var href = link.getAttribute('href');
    var text = link.textContent;
    var decoded = href;
    try { decoded = decodeURI(href); } catch (e) { /* 本来就不是编码过的 */ }
    var cut = text.search(STOP);
    if (cut < 0 || (decoded !== text && href !== text)) { return; } // 只管自动认出来的网址（文字就是网址本身）
    var kept = text.slice(0, cut);
    link.parentNode.insertBefore(document.createTextNode(text.slice(cut)), link.nextSibling);
    if (/^[a-z][a-z0-9+.-]*:\/\/[^/]/i.test(kept)) {
      link.href = kept;
      link.textContent = kept;
    } else {
      link.replaceWith(document.createTextNode(kept));
    }
  }

  // 用 http 加 IP 打开时没有 navigator.clipboard
  function copy(text) {
    var area = el('textarea', { style: 'position: fixed; top: 0; opacity: 0;' });
    area.value = text;
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { /* 下面提示 */ }
    area.remove();
    ui.toast(ok ? '已复制' : '复制失败');
  }

  // ---------- 每条消息 ----------
  function renderItem(item) {
    if (item.kind === 'user') {
      var bubble = el('div', { class: 'lr-bubble' + (item.slash ? ' lr-slash' : '') });
      var split = item.slash ? { text: item.text, files: [], refs: [] } : splitMessage(item.text);
      bubble.textContent = split.text;
      var images = (item.images || []).map(function (image) {
        if (!image.url) { return el('div', { class: 'lr-image-large', text: '图片' }); }
        var img = el('img', { src: image.url, alt: '图片', loading: 'lazy' });
        img.addEventListener('click', function () { showImage(image.url); });
        return img;
      });
      return el('div', { class: 'lr-user' }, [
        images.length ? el('div', { class: 'lr-images' }, images) : null,
        cardsOf(split),
        split.text.trim() ? bubble : null,
      ]);
    }
    if (item.kind === 'command') {
      return el('div', { class: 'lr-user' }, [el('div', { class: 'lr-bubble lr-slash', text: '! ' + item.text })]);
    }
    if (item.kind === 'text') {
      var box = markdown(item.text);
      box.classList.add('lr-text');
      if (item.error) { box.classList.add('lr-error'); }
      return box;
    }
    if (item.kind === 'thinking') {
      return item.ms >= 1000 ? el('div', { class: 'lr-thinking', text: '思考了 ' + Math.round(item.ms / 1000) + ' 秒' }) : el('div', { class: 'lr-hidden' });
    }
    if (item.kind === 'tool') {
      var details = el('details', { class: 'lr-tool' + (item.error ? ' lr-failed' : '') + (item.done ? '' : ' lr-running') });
      details.appendChild(el('summary', {}, [
        svg(toolIcon(item.name), 15),
        el('span', { class: 'lr-tool-label', text: item.label }),
        el('span', { class: 'lr-tool-summary', text: item.summary || '' }),
        svg('chevron', 14),
      ]));
      // 点开是一张卡片：上面 IN（命令、参数），下面 OUT（结果），和 Claude Code Desktop 一样
      var body = el('div', { class: 'lr-tool-body' });
      // 工具返回的图片（读的图片、截图）直接显示；读写的文件显示成卡片，点开预览或在编辑器里打开
      var shots = item.images && item.toolId ? toolShots(item, details) : null;
      if (shots) { body.appendChild(shots); } else if (item.file && !item.error) { body.appendChild(el('div', { class: 'lr-att-row lr-tool-file' }, [attachmentCard(item.file, null)])); }
      var card = el('div', { class: 'lr-io' });
      if (item.detail) { card.appendChild(el('div', { class: 'lr-io-row' }, [el('span', { class: 'lr-io-tag', text: 'IN' }), el('pre', { class: 'lr-io-text', text: item.detail })])); }
      var onlyImages = shots && item.done && !String(item.result || '').replace(/\[图片\]/g, '').trim();
      if (!onlyImages) {
        card.appendChild(el('div', { class: 'lr-io-row' + (item.error ? ' lr-io-error' : '') }, [
          el('span', { class: 'lr-io-tag', text: 'OUT' }),
          item.done ? el('pre', { class: 'lr-io-text', text: item.result || '（没有输出）' }) : el('span', { class: 'lr-io-wait', text: '还在运行…' }),
        ]));
      }
      if (card.childNodes.length) { body.appendChild(card); }
      if (item.task) {
        body.appendChild(el('button', {
          type: 'button', class: 'lr-task-link', text: item.name === 'Bash' ? '查看后台输出' : '查看子任务过程',
          onclick: function (event) { event.preventDefault(); openTask(item.task); },
        }));
      }
      details.appendChild(body);
      return linkWhenOpen(details);
    }
    // 后台任务结束、其他会话发来的、子任务交回的结果：不是你说的话，收成一行，点开看内容
    if (item.kind === 'event') {
      var head = [svg(item.icon || 'task', 15), el('span', { class: 'lr-tool-label', text: item.label }), el('span', { class: 'lr-tool-summary', text: item.summary || '' })];
      if (!item.detail) { return el('div', { class: 'lr-tool lr-flat' + (item.error ? ' lr-failed' : '') }, [el('div', { class: 'lr-tool-row' }, head)]); }
      var event = el('details', { class: 'lr-tool' + (item.error ? ' lr-failed' : '') });
      event.appendChild(el('summary', {}, head.concat([svg('chevron', 14)])));
      var content = item.markdown ? markdown(item.detail) : el('pre', { class: 'lr-pre', text: item.detail });
      if (item.markdown) { content.classList.add('lr-event-md'); }
      event.appendChild(el('div', { class: 'lr-tool-body' }, [content]));
      return linkWhenOpen(event);
    }
    if (item.kind === 'output') {
      return el('pre', { class: 'lr-pre lr-output', text: item.text });
    }
    if (item.kind === 'turn') {
      return el('div', { class: 'lr-turn' }, [el('span', { class: 'lr-turn-mark', text: '✻' }), el('span', { text: turnText(item) })]);
    }
    if (item.kind === 'note') {
      if (!item.detail) { return el('div', { class: 'lr-note', text: item.text }); }
      var note = el('details', { class: 'lr-note' });
      note.appendChild(el('summary', { text: item.text }));
      note.appendChild(el('pre', { class: 'lr-pre', text: item.detail }));
      return note;
    }
    return el('div', { class: 'lr-hidden' });
  }

  // 大图预览：点空白处或按 Esc 关掉；有路径时底下写完整路径
  // over：盖在整个页面上（侧栏里点开的），不给就盖在阅读视图上
  function showImage(url, filePath, over) {
    function close() { (over ? cover : layer).remove(); document.removeEventListener('keydown', onKey, true); }
    function onKey(event) { if (event.key === 'Escape') { event.preventDefault(); close(); } }
    var layer = el('div', { class: 'lr-lightbox', onclick: close }, [
      el('img', { src: url, alt: filePath ? baseName(filePath) : '图片' }),
      filePath ? el('div', { class: 'lr-lightbox-path', text: filePath, onclick: function (event) { event.stopPropagation(); } }) : null,
    ]);
    document.addEventListener('keydown', onKey, true);
    if (!over) { root.appendChild(layer); return; }
    var cover = el('div', { class: 'lr-scope lr-cover' }, [layer]);
    document.body.appendChild(cover);
  }

  // ---------- 工具结果里的图片：点开这一步时才去要（要带登录信息，所以先下载再显示） ----------
  var shotUrls = new Map(); // 'key|session \n 工具调用 ID \n 第几张' -> Promise<地址>
  function toolShotUrl(toolId, index) {
    var source = view.key ? 'key=' + encodeURIComponent(view.key) : view.session ? 'session=' + encodeURIComponent(view.session) : '';
    var cacheKey = source + '\n' + toolId + '\n' + index;
    if (!source) { return Promise.resolve(null); }
    if (!shotUrls.has(cacheKey)) {
      var token = '';
      try { token = localStorage.getItem('auth-token') || ''; } catch (e) { /* 没有就不带 */ }
      shotUrls.set(cacheKey, fetch('/__local/tool-image?' + source + '&id=' + encodeURIComponent(toolId) + '&i=' + index, { headers: { authorization: 'Bearer ' + token } })
        .then(function (response) { return response.ok ? response.blob() : null; })
        .then(function (blob) { return blob ? URL.createObjectURL(blob) : null; })
        .catch(function () { return null; }));
      if (shotUrls.size > 80) {
        var oldest = shotUrls.keys().next().value;
        shotUrls.get(oldest).then(function (url) { if (url) { URL.revokeObjectURL(url); } });
        shotUrls.delete(oldest);
      }
    }
    return shotUrls.get(cacheKey);
  }

  function toolShots(item, details) {
    var row = el('div', { class: 'lr-shots' });
    var count = Math.min(item.images, 8);
    var loaded = false;
    function load() {
      if (loaded || !details.open) { return; }
      loaded = true;
      Array.prototype.forEach.call(row.children, function (frame, index) {
        toolShotUrl(item.toolId, index).then(function (url) {
          if (!url) { frame.classList.add('lr-shot-gone'); frame.textContent = '图片读不到了'; return; }
          var img = el('img', { src: url, alt: item.file ? baseName(item.file) : '工具返回的图片' });
          frame.replaceChildren(img);
          frame.onclick = function () { showImage(url, item.file || null); };
        });
      });
    }
    for (var i = 0; i < count; i++) { row.appendChild(el('button', { type: 'button', class: 'lr-shot', 'aria-label': '看大图' })); }
    details.addEventListener('toggle', load);
    setTimeout(load, 0); // 重画时本来就是展开的
    return row;
  }

  // ---------- 附件：粘贴、拖进来、点加号传的文件，在输入框上方显示成小卡片，发送时把路径接在消息后面 ----------
  var IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif|svg)$/i;
  var attached = []; // 完整路径（没转义）
  var refs = []; // 引用的别的会话 [{ id, key, name, title, live }]
  var previewUrls = new Map(); // 路径 -> 预览地址（Promise）

  function baseName(filePath) { return filePath.split('/').pop() || filePath; }
  // 名字太长时保留开头和结尾（扩展名在结尾）：photo-2026…5129.png
  function shortName(filePath) {
    var name = baseName(filePath);
    return name.length > 22 ? name.slice(0, 10) + '…' + name.slice(-10) : name;
  }
  function unescapePath(text) { return text.replace(/\\(.)/g, '$1'); }
  function escapeForShell(filePath) { return L.escapePath ? L.escapePath(filePath) : filePath.replace(/[^A-Za-z0-9_\-.,\/:@%+=\u0080-\uffff]/g, '\\$&'); }

  function previewUrl(filePath) {
    if (!previewUrls.has(filePath)) {
      var project = ui.currentProject();
      previewUrls.set(filePath, !project ? Promise.resolve(null) : ui.send('POST', '/__local/preview', { projectId: project.projectId, path: filePath })
        .then(function (result) { return result.ok && result.body && result.body.url ? result.body.url : null; }));
    }
    return previewUrls.get(filePath);
  }

  // 图片点开大图；别的文件和点终端里的路径一样（编辑器、预览、在 Finder 里显示）
  function openAttachment(filePath, event, over) {
    if (IMAGE_FILE.test(filePath)) {
      previewUrl(filePath).then(function (url) { if (url) { showImage(url, filePath, over); } else { ui.toast('文件不存在，可能已经移走或删除'); } });
    } else if (L.openPathText) {
      L.openPathText(filePath, event ? event.clientX : 0, event ? event.clientY : 0);
    }
  }

  // 待办里用的小图：图片是缩略图，别的文件是图标加名字，点开和附件卡片一样
  function attachmentThumb(filePath) {
    var image = IMAGE_FILE.test(filePath);
    var node = el('button', { type: 'button', class: 'lr-thumb' + (image ? '' : ' lr-thumb-file'), title: filePath, 'aria-label': '预览 ' + baseName(filePath), onclick: function (event) { event.stopPropagation(); openAttachment(filePath, event, true); } },
      image ? [] : [svg('file', 14), el('span', { text: shortName(filePath) })]);
    if (image) {
      previewUrl(filePath).then(function (url) {
        if (url) { node.appendChild(el('img', { src: url, alt: '', loading: 'lazy', draggable: 'false' })); } else { node.classList.add('lr-thumb-file'); node.append(svg('file', 14), el('span', { text: shortName(filePath) })); }
      });
    }
    return node;
  }

  // 一张附件卡片：缩略图（不是图片就是文件图标）+ 缩短的名字；鼠标移上去显示完整路径，点开预览
  function attachmentCard(filePath, onRemove) {
    var image = IMAGE_FILE.test(filePath);
    var thumb = el('span', { class: 'lr-att-thumb' + (image ? '' : ' lr-att-file') }, image ? [] : [svg('file', 18)]);
    if (image) {
      previewUrl(filePath).then(function (url) {
        if (url) { thumb.appendChild(el('img', { src: url, alt: '', loading: 'lazy' })); } else { thumb.classList.add('lr-att-missing'); }
      });
    }
    var ext = (baseName(filePath).match(/\.([^.]+)$/) || [])[1];
    var card = el('div', { class: 'lr-att', title: filePath }, [
      el('button', { type: 'button', class: 'lr-att-open', 'aria-label': '预览 ' + baseName(filePath), onclick: function (event) { openAttachment(filePath, event); } }, [
        thumb,
        el('span', { class: 'lr-att-text' }, [
          el('span', { class: 'lr-att-name', text: shortName(filePath) }),
          el('span', { class: 'lr-att-kind', text: (image ? '图片' : '文件') + (ext ? ' · ' + ext.toUpperCase() : '') }),
        ]),
      ]),
      onRemove ? el('button', { type: 'button', class: 'lr-att-x', 'aria-label': '去掉 ' + baseName(filePath), onclick: onRemove }, [svg('close', 12)]) : null,
    ]);
    return card;
  }

  function renderTray() {
    if (!parts.tray) { return; }
    parts.tray.hidden = !attached.length && !refs.length;
    parts.tray.replaceChildren.apply(parts.tray, refs.map(function (ref) {
      return refCard(ref, function () {
        refs = refs.filter(function (item) { return item !== ref; });
        renderTray();
        syncComposer();
        saveDraft();
      });
    }).concat(attached.map(function (filePath) {
      return attachmentCard(filePath, function () {
        attached = attached.filter(function (item) { return item !== filePath; });
        renderTray();
        syncComposer();
        saveDraft();
      });
    })));
  }

  // ---------- 引用别的会话 ----------
  // 从侧边栏把会话拖进来（或点 + 选“引用会话”），发送时接在消息后面的是一段 Claude 看得懂的话，见 L.sessionRefText。
  // 会话在运行时 Claude 用 SendMessage 就能和它说话。记录里认出这段话，显示成卡片。
  var REF = /\s*［引用会话「([^」\n]*)」：([^\n]*?)会话 ID ([A-Za-z0-9-]+)］/g;
  function refCard(ref, onRemove) {
    if (ref.kind === 'quote') { return quoteCard(ref, onRemove); }
    return el('div', { class: 'lr-att lr-ref', title: '会话：' + ref.title + (ref.name && ref.name !== ref.title ? '\nClaude 用的名字：' + ref.name : '') }, [
      el('button', { type: 'button', class: 'lr-att-open', 'aria-label': '打开会话 ' + ref.title, onclick: function () { ui.goToSession(ref.id, { title: ref.title }); } }, [
        el('span', { class: 'lr-att-thumb lr-att-file' }, [svg('chat', 18)]),
        el('span', { class: 'lr-att-text' }, [
          el('span', { class: 'lr-att-name', text: ref.title }),
          el('span', { class: 'lr-att-kind', text: '会话' + (ref.live ? ' · 可以对话' : ' · 没在运行') }),
        ]),
      ]),
      onRemove ? el('button', { type: 'button', class: 'lr-att-x', 'aria-label': '去掉会话 ' + ref.title, onclick: onRemove }, [svg('close', 12)]) : null,
    ]);
  }

  function addRef(ref) {
    if (!ref || !ref.id) { return; }
    var own = ui.currentTab && ui.currentTab();
    if (own && ref.kind !== 'quote' && own.key === ref.key) { ui.toast('这就是现在这个会话，引用别的会话吧'); return; }
    if (!refs.some(function (item) { return item.id === ref.id; })) { refs.push(ref); }
    renderTray();
    syncComposer();
    saveDraft();
    if (!touch.matches) { parts.input.focus(); }
  }

  /** 你发的一条消息拆成：文字、附件、引用的会话。 */
  function splitMessage(text) {
    var found = [];
    var rest = String(text || '').replace(REF, function (all, title, how, id) { found.push({ title: title, id: id, live: how.indexOf('SendMessage') >= 0 }); return ''; });
    var quotes = [];
    rest = rest.replace(/\r\n?/g, '\n');
    for (var quote; (quote = /^\s*((?:>[^\n]*(?:\n|$))+)/.exec(rest)); rest = rest.slice(quote[0].length)) {
      quotes.push({ kind: 'quote', id: 'quote:' + quotes.length, text: quote[1].replace(/^> ?/gm, '').trim() });
    }
    var split = splitAttachments(quotes.length ? rest.replace(/^\s+/, '') : rest);
    quotes.forEach(function (ref) { ref.id = 'quote:' + ref.text; ref.title = ref.text.slice(0, 60); });
    split.refs = quotes.filter(function (ref) { return ref.text; }).concat(found);
    return split;
  }

  function cardsOf(split) {
    return split.files.length || split.refs.length ? el('div', { class: 'lr-att-row' }, split.refs.map(function (ref) { return refCard(ref, null); })
      .concat(split.files.map(function (filePath) { return attachmentCard(filePath, null); }))) : null;
  }

  // 消息末尾连着的一串文件路径（输入框上方的附件发出去就是这样），拆出来显示成附件卡片
  function splitAttachments(text) {
    var tokens = String(text || '').match(/(?:\\.|\S)+/g) || [];
    var files = [];
    while (tokens.length && /^\/(?:\\.|[^\s])+\.[A-Za-z0-9]{1,8}$/.test(tokens[tokens.length - 1])) {
      files.unshift(unescapePath(tokens.pop()));
    }
    if (!files.length) { return { text: text, files: [] }; }
    var rest = String(text);
    files.slice().reverse().forEach(function () { rest = rest.replace(/\s*(?:\\.|\S)+\s*$/, ''); });
    return { text: rest, files: files };
  }

  // “✻ 用时 7 分 32 秒 · 03:18 完成”（终端里是 Baked for 7m 32s · done 3:18 AM）
  function turnText(item) {
    var seconds = Math.max(0, Math.round(item.durationMs / 1000));
    var hours = Math.floor(seconds / 3600);
    var minutes = Math.floor(seconds % 3600 / 60);
    var rest = seconds % 60;
    var took = hours ? hours + ' 小时 ' + minutes + ' 分' : minutes ? minutes + ' 分 ' + rest + ' 秒' : rest + ' 秒';
    var text = '用时 ' + took;
    if (item.at) {
      var done = new Date(item.at);
      var clock = String(done.getHours()).padStart(2, '0') + ':' + String(done.getMinutes()).padStart(2, '0');
      var today = new Date().toDateString() === done.toDateString();
      text += ' · ' + (today ? '' : (done.getMonth() + 1) + ' 月 ' + done.getDate() + ' 日 ') + clock + ' 完成';
    }
    return text;
  }

  // 终端底部的“new task? /clear to save 144.6k tokens”：上下文很长又空闲时 Claude Code 给的建议，只画在屏幕上
  var CLEAR_TIP = /new task\?\s*\/clear to save\s+([\d.,]+\s*[kKmM]?)\s*tokens/;
  function clearTip() {
    var terminal = currentTerminal();
    if (!terminal) { return ''; }
    var lines = screenLines(terminal).filter(function (line) { return line.trim(); }); // 不是全屏模式时下面是空行，从最后一行字往上找
    for (var index = lines.length - 1; index >= 0 && index >= lines.length - 12; index -= 1) {
      var match = lines[index].match(CLEAR_TIP);
      if (match) { return match[1].replace(/\s+/g, ''); }
    }
    return '';
  }

  function fillComposer(text) {
    parts.input.value = text;
    autosize();
    syncComposer();
    if (!touch.matches) { parts.input.focus(); }
  }

  // ---------- 退回到一条消息之前 ----------
  // 就是 /rewind：替你打开它、走到这条消息、按回车，停在“代码和对话都退回 / 只退回对话 / …”那一步由你选。
  // 选完以后 Claude Code 把那句话放回终端的输入框，记录里却什么都不写（等你发下一条才分叉），
  // 所以这里把那句话挪到网页的输入框，并告诉服务器后面的先不显示。
  var rewinding = null; // { item } 从按钮点的那条；自己打 /rewind 的没有，按内容找
  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  function squashed(text) { return String(text || '').replace(/\[Image #\d+\]/g, '').replace(/\s+/g, ''); }

  // 终端输入框里现在的字（灰色的建议不算）；没找到输入框返回 null
  function terminalInput(terminal) {
    var buffer = terminal && terminal.buffer && terminal.buffer.active;
    if (!buffer) { return null; }
    var bottom = Math.min(buffer.length, buffer.baseY + terminal.rows) - 1;
    function text(y) { var line = buffer.getLine(y); return line ? line.translateToString(true) : ''; }
    for (var y = bottom; y > buffer.baseY; y -= 1) {
      if (text(y)[0] !== '❯' || !/^─{10,}/.test(text(y - 1))) { continue; }
      var out = '';
      var typed = ''; // 不算光标盖着的那个字
      var ghost = false;
      for (var row = y; row <= bottom && !/^─{10,}/.test(text(row)); row += 1) {
        var line = buffer.getLine(row);
        for (var x = 2; x < terminal.cols; x += 1) {
          var cell = line.getCell(x);
          if (!cell || !cell.getWidth()) { continue; }
          if (cell.isDim()) { ghost = true; continue; }
          out += cell.getChars() || ' ';
          if (!cell.isInverse()) { typed += cell.getChars(); }
        }
        out = out.replace(/ +$/, '') + '\n';
      }
      return ghost && !typed.trim() ? '' : out.trim(); // 灰色建议的第一个字在光标下面，是反白的不是灰的
    }
    return null;
  }

  // 你发的每条消息：退回到这条之前。电脑上鼠标移上去，按钮出现在下面；手机上是消息左边的 ⋯，点开选
  function addActions(node, item) {
    var row = el('div', { class: 'lr-acts' }, [
      el('button', { type: 'button', class: 'lr-act', title: '回到发这条消息之前，代码和对话退不退由你选', onclick: function () { rewindTo(item); } }, [svg('undo', 13), el('span', { text: 'Rewind' })]),
    ]);
    node.appendChild(row);
    var said = splitMessage(item.text).text.trim();
    var more = ui.moreButton(said.replace(/\s+/g, ' ') || '这条消息', function () {
      return [
        { icon: 'history', label: 'Rewind', sub: '回到发这条之前，代码和对话退不退由你选', action: function () { rewindTo(item); } },
        said ? { icon: 'chat', label: '引用这条', action: function () { addQuote(said); } } : null,
        said ? { icon: 'copy', label: '复制文字', action: function () { copy(said); } } : null,
      ];
    }, 'lr-more-btn');
    var last = row.previousElementSibling; // 和气泡排在一行；只有图片、附件的，跟着最后那一块
    var line = el('div', { class: 'lr-line' }, [more]);
    if (last) { last.replaceWith(line); line.appendChild(last); } else { node.insertBefore(line, row); }
  }

  function rewindable(item) { return item.kind === 'user' && !item.queued && !item.slash; }

  async function rewindTo(item) {
    if (rewinding) { return; }
    var terminal = currentTerminal();
    if (!view.live || !terminal || !L.shellConnected()) { ui.toast('这个会话没在运行，恢复以后才能 Rewind'); return; }
    if (promptState.dialog || promptState.prompt) { ui.toast('先处理或关掉上面的弹窗'); return; }
    if (view.status !== 'idle' || view.pending.length) { ui.toast('Claude 还在忙，等它做完或先停下再 Rewind'); return; }
    if (terminalInput(terminal)) { ui.toast('终端的输入框里还有没发出去的字，先去终端处理掉'); return; }
    var mine = rewinding = { item: item, key: view.key };
    promptState.hold = true; // 找到之前不显示弹窗，免得看着它一行行跳
    function type(text) { typeInto(terminal, function () { terminal.input(text, true); }); }
    function list() { var panel = L.parseDialog(terminal); return panel && panel.title === 'Rewind' && panel.current ? panel : null; }
    async function until(check, ms) {
      for (var waited = 0; waited < ms; waited += 20) { var value = check(); if (value) { return value; } await wait(20); }
      return check();
    }
    function labelOf(panel) { return squashed(panel.current.label + panel.current.value).replace(/(…|\.\.\.)$/, ''); }
    function print(panel) { return panel.current.y + JSON.stringify(panel.blocks.map(function (block) { return (block.items || []).map(function (other) { return [other.label, other.count, other.y]; }); })); }
    var found = false;
    try {
      type('/rewind');
      await wait(120);
      type('\r');
      var panel = await until(list, 4000);
      if (!panel) { ui.toast('没能打开 /rewind，去终端看看'); return; }
      var wanted = squashed(item.text);
      // 后面内容开头一样的消息要先跳过去
      var later = view.order.slice(view.order.indexOf(item.id) + 1).map(function (id) { return view.items.get(id); }).filter(function (other) { return other && rewindable(other); }).map(function (other) { return squashed(other.text); });
      var passed = 0;
      var up = terminal.modes && terminal.modes.applicationCursorKeysMode ? '\x1bOA' : '\x1b[A';
      for (var step = 0; step < 2000 && view.key === mine.key; step += 1) {
        var label = labelOf(panel);
        if (label && label !== '(current)' && wanted.indexOf(label) === 0) {
          if (passed === later.filter(function (text) { return text.indexOf(label) === 0; }).length) { found = true; break; }
          passed += 1;
        }
        var before = print(panel);
        type(up);
        var next = await until(function () { var now = list(); return now && print(now) !== before ? now : null; }, 500);
        if (!next) { break; } // 到顶了
        panel = next;
      }
      if (found) {
        type('\r');
        await until(function () { var now = list(); return now && /^Never mind/i.test(now.blocks.reduce(function (all, block) { return all.concat(block.items || []); }, []).map(function (other) { return other.label; }).pop() || ''); }, 2000);
      } else {
        rewinding = null;
        ui.toast('在 /rewind 里没找到这条（可能在压缩或恢复之前），可以在列表里自己选');
      }
    } finally {
      promptState.hold = false;
      if (!found) { rewinding = null; }
      syncPrompt();
    }
  }

  // /rewind 的弹窗关掉了：choice 是最后选的那一项
  async function settleRewind(panel, choice) {
    var asked = rewinding;
    rewinding = null;
    if (!/^(Restore|Summarize) /i.test(choice || '')) { return; }
    if (/^Restore code$/i.test(choice)) { ui.toast('代码已经 Rewind，对话没动'); return; }
    var key = view.key;
    var item = asked && asked.key === key ? asked.item : null;
    if (!item) { // 自己打的 /rewind：弹窗里写着是哪一条
      var lines = panel.blocks.reduce(function (all, block) { return all.concat(block.rows || []); }, []).map(function (row) { return row.text.trim(); }).filter(function (line) { return line[0] === '│'; });
      var shown = squashed(lines.slice(0, -1).map(function (line) { return line.slice(1); }).join(''));
      var same = view.order.map(function (id) { return view.items.get(id); }).filter(function (other) { return other && rewindable(other) && shown && squashed(other.text).indexOf(shown.replace(/…$/, '')) === 0; });
      item = same.length === 1 ? same[0] : null;
    }
    var summarize = /^Summarize/i.test(choice);
    var terminal = currentTerminal();
    var back = '';
    for (var waited = 0; waited < (summarize ? 120000 : 6000) && !back; waited += 150) {
      await wait(150);
      if (view.key !== key || currentTerminal() !== terminal) { return; }
      back = terminalInput(terminal) || '';
    }
    if (!back) { return; }
    if (!summarize && item) {
      await ui.api('/__local/transcript/rewind', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: key, epoch: view.epoch, item: item.id }) });
      if (view.key !== key) { return; }
    }
    if (item && squashed(item.text).slice(0, 12) !== squashed(back).slice(0, 12) && !/\[Image #/.test(back)) { return; } // 不是那句话，别动它
    typeInto(terminal, function () { terminal.input('\x03', true); }); // 输入框里有字时 Ctrl+C 是清空
    var split = splitMessage(item ? item.text : back);
    if (parts.input.value.trim() || attached.length || refs.length) {
      ui.toast('已 Rewind。输入框里有草稿，原来那句没有放回来');
    } else {
      parts.input.value = split.text.trim();
      attached = split.files;
      refs = split.refs.map(function (ref) { return ref.kind === 'quote' ? ref : Object.assign({ name: ref.title }, ref); });
      renderTray();
      autosize();
      syncComposer();
      saveDraft();
      if (!touch.matches) { parts.input.focus(); }
      if (item && item.images && item.images.length && !split.files.length) { ui.toast('已 Rewind。原来带的图片要重新加'); }
    }
    clearTimeout(view.timer);
    view.timer = null;
    poll();
  }

  // ---------- 引用对话里的一段文字 ----------
  // 选中文字，旁边出现“引用”；点了放到输入框上方，发出去是消息开头的 > 引用，记录里再认出来。
  var QUOTE_MAX = 6000;
  function addQuote(text) {
    text = text.length > QUOTE_MAX ? text.slice(0, QUOTE_MAX) + '…' : text;
    addRef({ kind: 'quote', id: 'quote:' + text, title: text.slice(0, 60), text: text });
  }
  function quoteText(ref) { return ref.text.split('\n').map(function (line) { return '> ' + line; }).join('\n'); }

  function quoteCard(ref, onRemove) {
    var text = el('span', { class: 'lr-quote-text', text: ref.text });
    return el('div', { class: 'lr-att lr-quote' + (onRemove ? '' : ' lr-quote-sent') }, [
      el('button', { type: 'button', class: 'lr-quote-open', title: onRemove ? ref.text.slice(0, 400) : '点开看全部', 'aria-label': '引用的内容', onclick: function (event) { if (!String(window.getSelection())) { event.currentTarget.parentNode.classList.toggle('lr-quote-full'); } } }, [text]),
      onRemove ? el('button', { type: 'button', class: 'lr-att-x', 'aria-label': '去掉这段引用', onclick: onRemove }, [svg('close', 12)]) : null,
    ]);
  }

  function selectedText() {
    var selection = window.getSelection();
    if (!view.shown || !selection || selection.isCollapsed || !selection.rangeCount) { return null; }
    var range = selection.getRangeAt(0);
    var box = range.commonAncestorContainer;
    if (box.nodeType !== 1) { box = box.parentElement; }
    if (!box || !(parts.scroll.contains(box) || (box.closest('#local-side') && !box.closest('.xterm')))) { return null; }
    var text = selection.toString().replace(/ /g, ' ').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
    return text ? { text: text, range: range } : null;
  }

  function setupQuote() {
    var pressed = false;
    var timer = null;
    var button = el('button', { type: 'button', class: 'lr-quote-btn', hidden: true, onclick: function () {
      var selected = selectedText();
      if (selected) { addQuote(selected.text); window.getSelection().removeAllRanges(); }
      button.hidden = true;
    } }, [svg('quote', 14), el('span', { text: '引用' })]);
    button.addEventListener('pointerdown', function (event) { event.preventDefault(); }); // 点它不能把选中的弄没
    button.addEventListener('mousedown', function (event) { event.preventDefault(); });
    document.body.appendChild(button);
    function update() {
      var selected = pressed ? null : selectedText();
      var rects = selected ? Array.prototype.filter.call(selected.range.getClientRects(), function (rect) { return rect.width > 0; }) : [];
      var area = parts.scroll.getBoundingClientRect();
      var last = rects[rects.length - 1];
      if (!last) { button.hidden = true; return; }
      button.hidden = false;
      var first = rects.reduce(function (one, rect) { return rect.top < one.top ? rect : one; });
      var inside = parts.scroll.contains(selected.range.commonAncestorContainer);
      var ceiling = (inside ? area.top : 0) + 6;
      var floor = (inside ? area.bottom : window.innerHeight) - button.offsetHeight - 6;
      var above = first.top - button.offsetHeight - 8;
      var below = last.bottom + (touch.matches ? 22 : 8); // 22：给手机的选择手柄留位置
      // 放在选中文字的上方；手机上那里是系统自己的菜单，放下方。放不下就换一边，两边都放不下贴着边
      var top = touch.matches ? (below <= floor ? below : Math.max(ceiling, Math.min(floor, above))) : above >= ceiling ? above : below <= floor ? below : ceiling;
      var edge = top > first.top ? last.right : (first.left + first.right) / 2;
      button.style.top = Math.round(top) + 'px';
      button.style.left = Math.round(Math.max(8, Math.min(window.innerWidth - button.offsetWidth - 8, edge - button.offsetWidth / 2))) + 'px';
    }
    function later(ms) { clearTimeout(timer); timer = setTimeout(update, ms); }
    document.addEventListener('pointerdown', function (event) { if (!button.contains(event.target)) { pressed = event.pointerType === 'mouse'; button.hidden = true; } }, true);
    ['pointerup', 'pointercancel'].forEach(function (type) { document.addEventListener(type, function () { pressed = false; later(30); }, true); });
    document.addEventListener('selectionchange', function () { if (window.getSelection().isCollapsed) { button.hidden = true; } else { later(touch.matches ? 350 : 80); } });
    document.addEventListener('scroll', function () { if (!button.hidden) { button.hidden = true; later(160); } }, true);
  }

  // ---------- 整体 ----------
  function build() {
    parts.list = el('div', { class: 'lr-list' });
    parts.more = el('button', { type: 'button', class: 'lr-more', hidden: true, onclick: showMore });
    parts.top = el('div', { class: 'lr-note', hidden: true, text: '更早的内容太长没有读进来，要看就切到终端往上翻' });
    parts.empty = el('div', { class: 'lr-empty', hidden: true }, [
      el('img', { class: 'lr-empty-mark', src: '/logo.svg', alt: '' }),
      el('div', { class: 'lr-empty-text', text: '有什么可以帮你的？' }),
    ]);
    parts.extra = el('div', { class: 'lr-extra' }); // 排队中、发送中、正在工作
    parts.scroll = el('div', { class: 'lr-scroll' }, [el('div', { class: 'lr-column' }, [parts.top, parts.more, parts.empty, parts.list, parts.extra])]);
    parts.scroll.addEventListener('scroll', function () {
      var top = parts.scroll.scrollTop;
      var height = parts.scroll.scrollHeight;
      var shrunk = height < lastHeight - 1; // 内容变短带来的滚动，不是你翻的
      lastHeight = height;
      // 滑到最上面：自动接上更早的（和点“显示更早的”一样，停在原来看的地方）
      if (top < 80 && !shrunk && !parts.more.hidden && !view.loadingMore) {
        view.loadingMore = true;
        requestAnimationFrame(function () { showMore(); view.loadingMore = false; });
      }
      if (bottomGap() < 4) {
        view.follow = true;
        parts.jump.hidden = true;
      } else if (top < lastScrollTop - 1) {
        view.follow = false; // 往上翻了
      }
      lastScrollTop = top;
    }, { passive: true });
    parts.scroll.addEventListener('toggle', function () { toggledAt = Date.now(); }, true);
    // 点开、收起工具调用时，被点的那一行钉在屏幕上原来的位置：浏览器的 toggle 事件比“贴着底部”的检查晚到，
    // 不钉住的话画面会被拉走。点开说明在看这一条，也就不再自动贴着底部。
    parts.scroll.addEventListener('click', function (event) {
      var summary = event.target.closest && event.target.closest('summary');
      if (!summary || !parts.scroll.contains(summary)) { return; }
      toggledAt = Date.now();
      view.follow = false;
      pinRow(summary);
    }, true);
    parts.scroll.addEventListener('click', onListClick);
    // 你自己开始滚动：马上放开钉住的那一行
    ['wheel', 'touchstart'].forEach(function (type) { parts.scroll.addEventListener(type, unpin, { passive: true }); });
    parts.scroll.addEventListener('pointerdown', function (event) { if (event.target === parts.scroll) { unpin(); } }); // 拖滚动条
    parts.scroll.addEventListener('keydown', function (event) { if (/^(Arrow|Page|Home|End| )/.test(event.key)) { unpin(); } });
    parts.jump = el('button', { type: 'button', class: 'lr-jump', hidden: true, 'aria-label': '到最新', onclick: function () { toBottom(true); } }, [svg('down', 18)]);

    parts.waiting = el('div', { class: 'lr-waiting', hidden: true }); // 内容见 syncPrompt
    // 手机上选项菜单是底部面板，后面这层把对话压暗；点它把面板收成输入框上方的一条
    parts.promptShade = el('div', { class: 'lr-prompt-shade', onclick: function () { if (!promptState.dialog) { setPromptMin(true); } } });
    parts.input = el('textarea', { class: 'lr-input', rows: 1, placeholder: '回复 Claude…', 'aria-label': '给 Claude 的消息' });
    parts.slash = L.createSlash ? L.createSlash({ input: parts.input, run: submit, changed: function () { autosize(); syncComposer(); saveDraft(); }, touch: function () { return touch.matches; } }) : null;
    if (parts.slash) { parts.input.addEventListener('blur', function () { setTimeout(function () { if (document.activeElement !== parts.input) { parts.slash.close(); } }, 150); }); }
    parts.input.addEventListener('input', function () { autosize(); syncComposer(); if (parts.slash) { parts.slash.update(); } clearTimeout(parts.draftTimer); parts.draftTimer = setTimeout(saveDraft, 400); });
    parts.input.addEventListener('keydown', function (event) {
      if (parts.slash && parts.slash.key(event)) { event.preventDefault(); event.stopPropagation(); return; }
      // ⌘/Win/Ctrl+回车换行（Shift+回车浏览器自己会换）。insertText 能照常撤销
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) { event.preventDefault(); document.execCommand('insertText', false, '\n'); return; }
      // 手机键盘的回车是换行；有实体键盘时回车发送，Claude 在忙就放进待办
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !touch.matches) {
        event.preventDefault();
        enter();
      }
    });
    parts.input.addEventListener('paste', function (event) {
      var data = event.clipboardData;
      var list = data ? Array.prototype.slice.call(data.files || []) : [];
      if (!list.length || data.getData('text/plain')) { return; } // 普通文字照常粘贴
      event.preventDefault();
      // 本机上在 Finder 里复制的文件：用原来的路径；截图之类剪贴板里没有文件的，传上去
      var local = L.onThisMac && L.onThisMac() && L.clipboardFilePaths ? L.clipboardFilePaths() : Promise.resolve([]);
      local.then(function (paths) { if (paths.length) { deliver(paths.map(L.escapePath)); } else { upload(list); } });
    });
    parts.attach = el('button', { type: 'button', class: 'lr-round lr-attach', 'aria-label': '加照片、文件，或引用别的会话', onclick: openAttach }, [svg('plus', 20)]);
    parts.uploading = el('span', { class: 'lr-uploading' });
    parts.send = el('button', { type: 'button', class: 'lr-round lr-send', 'aria-label': '发送', onclick: function () { if (parts.send.dataset.mode === 'stop') { interrupt(); } else { enter(); } } }, [svg('up', 18)]);
    parts.tasksBar = el('button', { type: 'button', class: 'lr-tasks-bar', hidden: true, onclick: function () { if (L.side) { L.side.toggleTasks(); } } });
    parts.now = el('button', { type: 'button', class: 'lr-round lr-attach lr-now', hidden: true, title: '现在就发：不进待办，Claude 做着手上的事时就能看到', 'aria-label': '现在就发', onclick: submit }, [svg('now', 18)]);
    parts.todoSlot = el('div', { class: 'lr-todo-slot' }); // 输入框上方的待办小列表，见 todos.js
    var composer = el('div', { class: 'lr-composer' }, [
      el('div', { class: 'lr-bars' }, [parts.tasksBar]),
      parts.todoSlot,
      parts.waiting,
      parts.slash ? parts.slash.box : null,
      el('div', { class: 'lr-box' }, [
        parts.tray = el('div', { class: 'lr-tray', hidden: true }),
        parts.input,
        el('div', { class: 'lr-actions' }, [parts.attach, parts.uploading, el('span', { class: 'lr-space' }), parts.now, parts.send]),
      ]),
    ]);
    root = el('div', { id: 'local-reader', hidden: true }, [parts.scroll, parts.jump, parts.promptShade, composer]);
    // 图片加载完、代码排好版等让内容变高时，停在底部的话继续贴着底部
    if (window.ResizeObserver) {
      new ResizeObserver(function () {
        if (view.follow && view.shown && !pinned && Date.now() - toggledAt > 400) { toBottom(false); }
      }).observe(parts.scroll.firstChild);
    }
    // 电脑上把文件拖进来：传到项目文件夹，路径放进输入框
    root.addEventListener('dragover', function (event) {
      if (event.dataTransfer && Array.prototype.indexOf.call(event.dataTransfer.types || [], ui.SESSION_TYPE) >= 0) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        root.classList.add('lr-drop', 'lr-drop-session');
        return;
      }
      if (!event.dataTransfer || Array.prototype.indexOf.call(event.dataTransfer.types || [], 'Files') < 0) { return; }
      event.preventDefault();
      root.classList.add('lr-drop');
    });
    root.addEventListener('dragleave', function (event) { if (!root.contains(event.relatedTarget)) { root.classList.remove('lr-drop', 'lr-drop-session'); } });
    root.addEventListener('drop', function (event) {
      root.classList.remove('lr-drop', 'lr-drop-session');
      var session = event.dataTransfer ? event.dataTransfer.getData(ui.SESSION_TYPE) : '';
      if (session) {
        event.preventDefault();
        try { addRef(JSON.parse(session)); } catch (e) { /* 不是我们的 */ }
        return;
      }
      var list = event.dataTransfer ? Array.prototype.slice.call(event.dataTransfer.files || []) : [];
      if (!list.length) { return; }
      event.preventDefault();
      // 本机上从 Finder 拖来的：用原来的路径，不复制（文件夹也行）；对不上再传到项目文件夹
      // 事件结束后 items 就读不了，先记下哪些是文件夹
      var items = event.dataTransfer.items || [];
      var isDir = list.map(function (file, index) {
        var entry = items[index] && items[index].webkitGetAsEntry ? items[index].webkitGetAsEntry() : null;
        return Boolean(entry && entry.isDirectory);
      });
      var original = L.dragFilePaths ? L.dragFilePaths(event.dataTransfer) : Promise.resolve([]);
      original.then(function (paths) {
        if (paths.length) { deliver(paths.map(L.escapePath)); return; }
        if (isDir.indexOf(true) >= 0) { ui.toast('文件夹只能在这台 Mac 上从 Finder 拖进来'); }
        var files = list.filter(function (file, index) { return !isDir[index]; });
        if (files.length) { upload(files); }
      });
    });
    document.body.appendChild(root);
    setupQuote();
  }

  function autosize() {
    parts.input.style.height = 'auto';
    parts.input.style.height = Math.min(parts.input.scrollHeight, Math.round(window.innerHeight * 0.35)) + 'px';
  }

  function syncComposer() {
    var stop = view.status === 'busy' && !parts.input.value.trim() && !attached.length && !refs.length;
    var later = !stop && toTodo();
    var mode = stop ? 'stop' : later ? 'todo' : 'send';
    if (parts.send.dataset.mode !== mode) { // 每半秒都会调用，没变就不碰 DOM
      parts.send.dataset.mode = mode;
      parts.send.replaceChildren(svg(stop ? 'stop' : later ? 'todo' : 'up', stop ? 16 : 18));
      parts.send.setAttribute('aria-label', stop ? '停止' : later ? '加到待办，Claude 做完手上的就做' : '发送');
    }
    var disabled = !stop && !parts.input.value.trim() && !attached.length && !refs.length;
    if (parts.send.disabled !== disabled) { parts.send.disabled = disabled; }
    if (parts.now.hidden === later) { parts.now.hidden = !later; }
    var uploading = ui.uploading();
    var label = uploading ? '上传中 ' + uploading : '';
    if (parts.uploading.textContent !== label) { parts.uploading.textContent = label; }
    if (parts.attach.disabled !== Boolean(uploading)) { parts.attach.disabled = Boolean(uploading); }
  }

  var pinned = null;
  // 钉住期间只抵消“内容变高”带来的位移；你一滚动（滚轮、触摸、键盘、拖滚动条，或者滚动位置不是这里改的）就放开，
  // 否则每一帧都把你滚过的距离拉回去，画面一抽一抽的。钉住时关掉浏览器自己的滚动锚定，免得两边互相抵消。
  function pinRow(node) {
    var first = !pinned;
    pinned = { node: node, top: node.getBoundingClientRect().top, until: Date.now() + 700, scrollTop: parts.scroll.scrollTop };
    parts.scroll.classList.add('lr-pinning');
    if (first) { requestAnimationFrame(holdPin); }
  }
  function unpin() {
    if (!pinned) { return; }
    pinned = null;
    parts.scroll.classList.remove('lr-pinning');
    if (bottomGap() < 4) { view.follow = true; parts.jump.hidden = true; } else { parts.jump.hidden = false; }
  }
  function holdPin() {
    if (!pinned) { return; }
    if (Date.now() > pinned.until || !pinned.node.isConnected || Math.abs(parts.scroll.scrollTop - pinned.scrollTop) > 1) { unpin(); return; }
    // 那一行被收进了折叠的分组：量出来的位置是 0，照着挪会每帧往上滚几百像素，一路飞到很久以前
    if (!pinned.node.getClientRects().length) { unpin(); return; }
    var moved = pinned.node.getBoundingClientRect().top - pinned.top;
    if (Math.abs(moved) >= 1) {
      parts.scroll.scrollTop += moved;
      lastScrollTop = parts.scroll.scrollTop;
    }
    pinned.scrollTop = parts.scroll.scrollTop;
    requestAnimationFrame(holdPin);
  }

  function bottomGap() {
    var scroll = parts.scroll;
    return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
  }

  function toBottom(smooth) {
    view.follow = true;
    parts.jump.hidden = true;
    if (bottomGap() < 1) { return; }
    parts.scroll.scrollTo({ top: parts.scroll.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    lastScrollTop = parts.scroll.scrollTop;
  }

  function showMore() {
    var before = parts.scroll.scrollHeight - parts.scroll.scrollTop;
    view.limit = Math.max(view.limit, view.order.length - view.order.indexOf(view.firstId)) + PAGE;
    render();
    parts.scroll.scrollTop = parts.scroll.scrollHeight - before; // 停在原来看的地方
  }

  // 连着的几次工具调用收成一行：“运行了 2 个命令，读取了 3 个文件 ›”，点开是每一次（同 Claude Code Desktop）
  var groups = new Map(); // 这一串第一个工具的 ID -> { node, body, label }
  var GROUP_NOUNS = [
    [/^(Bash|BashOutput|KillShell|PowerShell)$/, '运行了 ', ' 个命令'],
    [/^Read$/, '读取了 ', ' 个文件'],
    [/^(Write|Edit|MultiEdit|NotebookEdit)$/, '修改了 ', ' 个文件'],
    [/^(Grep|Glob|LS)$/, '搜索了 ', ' 次'],
    [/^(WebFetch|WebSearch)$/, '查了 ', ' 次网页'],
    [/^(Agent|Task)$/, '派出 ', ' 个子任务'],
    [/^mcp__/, '调用了 ', ' 次外部工具'],
    [/./, '用了 ', ' 次其他工具'],
  ];

  function groupLabel(items) {
    var counts = GROUP_NOUNS.map(function () { return 0; });
    items.forEach(function (item) {
      for (var i = 0; i < GROUP_NOUNS.length; i += 1) { if (GROUP_NOUNS[i][0].test(item.name || '')) { counts[i] += 1; break; } }
    });
    return GROUP_NOUNS.map(function (noun, i) { return counts[i] ? noun[1] + counts[i] + noun[2] : ''; }).filter(Boolean).join('，');
  }

  // 把 parent 的子元素变成 want：已经在对的位置上的一个都不碰（整个重放会丢掉滚动位置的参照，里面代码框滚到哪了也会没）
  function arrange(parent, want) {
    var keep = new Set(want);
    Array.prototype.slice.call(parent.children).forEach(function (node) { if (!keep.has(node)) { node.remove(); } });
    var next = parent.firstChild;
    want.forEach(function (node) {
      if (node === next) { next = next.nextSibling; } else { parent.insertBefore(node, next); }
    });
  }

  // 从第几条开始显示。在看前面的内容时，新来的只加在后面，前面的不收走；
  // 贴着底部时也攒够 40 条再收，不用每来一条都动最前面。
  function windowStart() {
    var start = Math.max(0, view.order.length - view.limit);
    var shown = view.firstId === null ? -1 : view.order.indexOf(view.firstId);
    if (shown >= 0 && shown < start && (!view.follow || start - shown < 40)) { start = shown; }
    view.firstId = view.order.length ? view.order[start] : null;
    return start;
  }

  // 没贴着底部时，重画前后让正在看的那一条留在屏幕上原来的位置。返回重画之后要调用的函数。
  function holdPlace() {
    if (view.follow || pinned) { return function () {}; }
    var box = parts.scroll.getBoundingClientRect();
    var marks = [];
    nodes.forEach(function (entry, id) {
      var rect = marks.length < 12 && entry.node.getClientRects().length ? entry.node.getBoundingClientRect() : null;
      if (rect && rect.bottom > box.top && rect.top < box.bottom) { marks.push({ id: id, top: rect.top }); }
    });
    var below = parts.scroll.scrollHeight - parts.scroll.scrollTop;
    var reread = adopted;
    adopted = false;
    return function () {
      var mark = marks.find(function (item) { var entry = nodes.get(item.id); return entry && entry.node.isConnected && entry.node.getClientRects().length; });
      if (!mark) { // 看的那几条都没了：至少停在离底部一样远的地方
        if (marks.length || reread) { parts.scroll.scrollTop = parts.scroll.scrollHeight - below; lastScrollTop = parts.scroll.scrollTop; }
        return;
      }
      var moved = nodes.get(mark.id).node.getBoundingClientRect().top - mark.top;
      if (Math.abs(moved) < 1) { return; }
      parts.scroll.scrollTop += moved;
      lastScrollTop = parts.scroll.scrollTop;
    };
  }

  function groupTools(ids, nodesList) {
    var result = [];
    var run = [];
    var used = new Set();
    function flush() {
      if (run.length < 2) {
        run.forEach(function (entry) { result.push(entry.node); });
      } else {
        var key = run[0].id;
        used.add(key);
        var group = groups.get(key);
        if (!group) { // 开头几个翻出了显示范围：还是原来那一组，展开着的照旧展开
          groups.forEach(function (other, old) {
            if (!group && !used.has(old) && run.some(function (entry) { return entry.node.parentNode === other.body; })) { group = other; groups.delete(old); groups.set(key, other); }
          });
        }
        if (!group) {
          group = { node: el('details', { class: 'lr-tool lr-group lr-item' }), body: el('div', { class: 'lr-group-body' }), label: null, now: null, state: '' };
          group.label = el('span', { class: 'lr-tool-label' });
          group.now = el('span', { class: 'lr-tool-summary' });
          group.icon = el('span', { class: 'lr-group-icon' });
          group.node.append(el('summary', {}, [group.icon, group.label, group.now, svg('chevron', 14)]), group.body);
          group.node.open = run.some(function (entry) { return entry.node.open; }); // 单独一条时就展开着看的，并进来不要收掉
          groups.set(key, group);
        }
        var items = run.map(function (entry) { return entry.item; });
        var running = items.filter(function (item) { return !item.done; });
        var failed = items.some(function (item) { return item.error; });
        var label = groupLabel(items);
        if (group.label.textContent !== label) { group.label.textContent = label; }
        // 还在跑：后面跟上正在做的那一步
        var now = running.length ? running[running.length - 1] : null;
        var nowText = now ? (now.label + ' ' + (now.summary || '')).trim() : '';
        if (group.now.textContent !== nowText) { group.now.textContent = nowText; }
        var state = (running.length ? 'run' : '') + (failed ? 'fail' : '');
        if (group.state !== state || !group.icon.firstChild) {
          group.state = state;
          group.icon.replaceChildren(svg(running.length ? 'tool' : failed ? 'close' : 'list', 15));
          group.node.classList.toggle('lr-running', Boolean(running.length));
          group.node.classList.toggle('lr-failed', failed && !running.length);
        }
        arrange(group.body, run.map(function (entry) { return entry.node; }));
        result.push(group.node);
      }
      run = [];
    }
    ids.forEach(function (id, index) {
      var item = view.items.get(id);
      if (item && item.kind === 'tool') { run.push({ id: id, item: item, node: nodesList[index] }); } else { flush(); result.push(nodesList[index]); }
    });
    flush();
    groups.forEach(function (group, key) { if (!used.has(key)) { groups.delete(key); } });
    return result;
  }

  function render() {
    if (!root) { return; }
    var stick = view.follow;
    var grew = false;
    var restore = holdPlace();
    var visible = view.order.slice(windowStart());
    var wanted = visible.map(function (id) {
      var item = view.items.get(id);
      var entry = nodes.get(id);
      if (!entry || entry.rev !== item.rev) {
        var node = renderItem(item);
        if (rewindable(item)) { addActions(node, item); }
        node.classList.add('lr-item', 'lr-' + item.kind);
        if (entry && entry.node.tagName === 'DETAILS' && node.tagName === 'DETAILS') { node.open = entry.node.open; } // 展开着的保持展开
        if (entry) { entry.node.replaceWith(node); } else { grew = true; }
        entry = { rev: item.rev, node: node };
        nodes.set(id, entry);
      }
      return entry.node;
    });
    wanted = groupTools(visible, wanted);
    arrange(parts.list, wanted);
    var keep = new Set(visible);
    nodes.forEach(function (entry, id) { if (!keep.has(id)) { nodes.delete(id); } });

    var hidden = view.order.length - visible.length;
    parts.more.hidden = hidden <= 0;
    parts.more.textContent = '显示更早的 ' + Math.min(hidden, PAGE) + ' 条';
    parts.top.hidden = !view.truncated || hidden > 0;
    parts.empty.hidden = !(view.empty || (!view.order.length && view.rev)) || view.pending.length > 0;

    // 排队、发送中、正在工作这几行：和上次一样就不重画（每次轮询都重画会让底部抖一下）
    var tip = view.status === 'busy' || view.pending.length ? '' : clearTip();
    var signature = JSON.stringify([view.queue, view.pending.map(function (entry) { return [entry.text, Date.now() - entry.at > PENDING_MS]; }), view.status === 'busy', view.failed, tip]);
    var extraChanged = signature !== extraSignature;
    extraSignature = signature;
    var extra = [];
    // 排队的消息和 Claude Code 里一样标 Queued
    if (extraChanged) view.queue.forEach(function (text) { extra.push(el('div', { class: 'lr-user lr-faded' }, [el('div', { class: 'lr-bubble', text: text }), el('div', { class: 'lr-tag lr-native', text: 'Queued' })])); });
    if (extraChanged) view.pending.forEach(function (entry) {
      var late = Date.now() - entry.at > PENDING_MS;
      var split = splitMessage(entry.text);
      extra.push(el('div', { class: 'lr-user lr-faded' }, [
        cardsOf(split),
        split.text.trim() ? el('div', { class: 'lr-bubble', text: split.text }) : null,
        late ? el('button', { type: 'button', class: 'lr-tag lr-tag-link', text: '一直没出现，去终端看看', onclick: function () { setOpen(false); } })
          : view.status === 'busy' ? el('div', { class: 'lr-tag lr-native', text: 'Queued' }) : null,
      ]));
    });
    if (extraChanged && view.status === 'busy') {
      parts.live = el('div', { class: 'lr-live', hidden: true });
      extra.push(parts.live);
      parts.workingGlyph = el('span', { class: 'lr-spark', text: '✻' });
      parts.workingText = el('span', { class: 'lr-working-text' });
      extra.push(el('div', { class: 'lr-working' }, [parts.workingGlyph, parts.workingText]));
      syncWorking();
    }
    if (extraChanged && tip) {
      extra.push(el('div', { class: 'lr-hint' }, [
        el('span', { text: '新任务？用 /clear 清空上下文，可以省下 ' + tip + ' token' }),
        el('button', { type: 'button', class: 'lr-hint-btn', text: '填入 /clear', onclick: function () { fillComposer('/clear'); } }),
      ]));
    }
    if (extraChanged && view.failed) {
      extra.push(el('div', { class: 'lr-note', text: '读不到对话内容，稍后自动重试' }));
    }
    if (extraChanged) { parts.extra.replaceChildren.apply(parts.extra, extra); }

    if (!extraChanged && view.status === 'busy') { syncWorking(); } // 记录刚到：同一刻收起预览，免得两份一起出现
    syncPrompt();
    syncComposer();
    if (!stick) { restore(); }
    if (stick && adopted) { grew = true; adopted = false; }
    if (stick && !pinned) { if (grew || extraChanged) { toBottom(false); } } else if (grew) { parts.jump.hidden = false; }
  }

  function onListClick(event) {
    var code = event.target.closest && event.target.closest('.lr-path');
    if (!code || !L.openPathText || String(window.getSelection())) { return; } // 在选文字，不是点
    var target = code.dataset.path || code.textContent;
    if (code.dataset.path && IMAGE_FILE.test(target)) { openAttachment(target, event); return; }
    L.openPathText(target, event.clientX, event.clientY).then(function (found) {
      if (!found) { ui.toast('找不到这个文件'); }
    });
  }

  // ---------- 读内容 ----------
  // 每个标签各有一份没发出去的草稿（存在本浏览器里，刷新也在）
  var DRAFTS = 'local-reader-drafts';
  var drafts = {};
  try { drafts = JSON.parse(localStorage.getItem(DRAFTS) || '{}') || {}; } catch (e) { drafts = {}; }
  function draftId(key, session) { return key || session || ''; }
  function saveDraft() {
    var id = draftId(view.key, view.session);
    if (!id || !parts.input) { return; }
    var text = parts.input.value;
    if (text.trim() || attached.length || refs.length) { drafts[id] = { text: text, files: attached.slice(), refs: refs.slice(), at: Date.now() }; } else { delete drafts[id]; }
    var ids = Object.keys(drafts).sort(function (a, b) { return drafts[b].at - drafts[a].at; });
    ids.slice(50).forEach(function (old) { delete drafts[old]; });
    try { localStorage.setItem(DRAFTS, JSON.stringify(drafts)); } catch (e) { /* 存不下就算了 */ }
  }
  function loadDraft() {
    if (!parts.input) { return; }
    var draft = drafts[draftId(view.key, view.session)];
    var text = draft ? draft.text : '';
    if (parts.input.value !== text) {
      parts.input.value = text;
      autosize();
    }
    var files = draft && Array.isArray(draft.files) ? draft.files.filter(function (item) { return typeof item === 'string'; }) : [];
    var draftRefs = draft && Array.isArray(draft.refs) ? draft.refs.filter(function (item) { return item && typeof item.id === 'string' && typeof item.title === 'string'; }) : [];
    if (files.join('\n') !== attached.join('\n') || JSON.stringify(draftRefs) !== JSON.stringify(refs)) {
      attached = files;
      refs = draftRefs;
      renderTray();
      syncComposer();
    }
  }

  function reset(key, session) {
    var moving = draftId(key, session) !== draftId(view.key, view.session);
    if (moving) { saveDraft(); }
    view.key = key;
    view.session = session;
    if (moving) { loadDraft(); }
    view.epoch = null;
    view.rev = 0;
    view.items = new Map();
    view.order = [];
    view.queue = [];
    view.pending = [];
    view.status = null;
    view.empty = false;
    view.truncated = false; // 上一个对话太长没读全，不关这一个的事
    view.limit = PAGE;
    view.firstId = null;
    view.follow = true;
    extraSignature = '';
    nodes = new Map();
    if (parts.list) { parts.list.replaceChildren(); }
  }

  function poll() {
    clearTimeout(view.timer);
    view.timer = null;
    if (!view.shown || document.hidden || view.asking) { return; }
    var key = ui.pageTabKey() || null;
    var session = L.currentSessionId ? L.currentSessionId() : null;
    if (key !== view.key || (!key && session !== view.session)) { reset(key, session); }
    if (!key && !session) { view.empty = true; render(); bootReady(); return; }
    var asked = key || session;
    var ask = ++view.ask; // 等待期间切了标签：这次的结果作废，也不再排下一次（新标签已经在问了）
    view.asking = true;
    ui.api('/__local/transcript?' + (key ? 'key=' + encodeURIComponent(key) : 'session=' + encodeURIComponent(session))
      + '&epoch=' + encodeURIComponent(view.epoch || '') + '&since=' + view.rev).then(function (result) {
      if (ask !== view.ask || (view.key || view.session) !== asked) { return; }
      view.failed = !result.ok;
      if (result.ok && result.body) { accept(result.body); }
      if (result.status === 404) { ui.toast('重启 launcher 后才能用阅读视图'); setOpen(false); }
      render();
      bootReady();
    }).finally(function () {
      if (ask !== view.ask) { return; }
      view.asking = false;
      if (view.shown && !view.timer) { view.timer = setTimeout(poll, view.status === 'busy' || view.pending.length ? BUSY_POLL_MS : IDLE_POLL_MS); }
    });
  }

  // 服务端重新读了一遍记录（重启过，或这个会话被挤出了缓存）：编号全变了，内容多半一样。
  // 按 uid 对上原来的，没变的那一条原样留在屏幕上。清空重画的话滚动位置会掉到最上面，接着又自动翻出更早的，人就跑到很久以前去了。
  function adopt(items) {
    function same(item) { return JSON.stringify(Object.assign({}, item, { id: 0, rev: 0 })); }
    var old = new Map(); // uid -> 原来的编号
    view.items.forEach(function (item, id) { if (item.uid) { old.set(item.uid, id); } });
    var kept = new Map();
    var renamed = new Map(); // 原来的编号 -> 新编号
    var fresh = new Map();
    items.forEach(function (item, index) {
      var was = item.uid ? old.get(item.uid) : undefined;
      var entry = was === undefined ? null : nodes.get(was);
      if (was !== undefined) {
        renamed.set(was, item.id);
        var before = view.items.get(was);
        var equal = same(before) === same(item);
        if (equal) { item = items[index] = Object.assign(before, { id: item.id, rev: item.rev }); } // 画好的那一条里的按钮认的是原来这个对象
        if (entry) { entry.rev = equal ? item.rev : -1; kept.set(item.id, entry); }
      }
      fresh.set(item.id, item);
    });
    nodes = kept; // 没对上的留给 render 去掉：先记下正在看的位置，再动页面
    adopted = true;
    view.items = fresh;
    var regrouped = new Map();
    groups.forEach(function (group, key) { regrouped.set(renamed.has(key) ? renamed.get(key) : 'old' + key, group); });
    groups = regrouped;
    view.firstId = renamed.has(view.firstId) ? renamed.get(view.firstId) : null;
    if (!kept.size) { view.follow = true; } // 换了一段对话，没有可接的
  }

  function accept(body) {
    view.status = body.status;
    if (L.todos) { setTimeout(L.todos.tick, 0); }
    view.waitingFor = body.waitingFor;
    view.live = body.live;
    if (body.empty) {
      if (view.order.length) { reset(view.key, view.session); }
      view.empty = true;
      return;
    }
    view.empty = false;
    if (body.same) { return; }
    if (body.epoch !== view.epoch) {
      adopt(body.items || []);
      view.epoch = body.epoch;
    }
    view.rev = body.rev;
    view.truncated = body.truncated;
    (body.items || []).forEach(function (item) { view.items.set(item.id, item); });
    if (body.order) { view.order = body.order.filter(function (id) { return view.items.has(id); }); }
    if (body.queue) { view.queue = body.queue; }
    // 发出去的话出现在记录或排队里了，就不用再单独显示
    // 终端粘贴时换行会变成回车等，比较时不看空白
    var squash = function (text) { return String(text).replace(/\s+/g, ''); };
    var seen = (body.items || []).filter(function (item) { return item.kind === 'user'; }).map(function (item) { return squash(item.text); }).concat(view.queue.map(squash));
    view.pending = view.pending.filter(function (entry) { return seen.indexOf(squash(entry.text)) < 0; });
  }

  // ---------- 发消息 ----------
  // 页面上正连着的终端（阅读视图盖在它上面，它还在）。
  var terminals = [];
  L.eachTerminal(function (terminal) { terminals.push(terminal); });

  function currentTerminal() {
    terminals = terminals.filter(function (terminal) { return terminal.element && terminal.element.isConnected; });
    return terminals.filter(function (terminal) { return terminal.element.offsetWidth > 0; }).pop() || null;
  }

  // ---------- 正在工作那一行：用 Claude Code 自己的文字 ----------
  // 终端里 Claude 画的状态行（比如“✻ Mulling… (12s · ↓ 1.2k tokens · esc to interrupt)”）原样搬过来，
  // 去掉 esc 的提示（这里有停止按钮）。读不到时从 Claude Code 同一份词表里随便挑一个（它们是固定的词，不是模型生成的）。
  var SPINNER = /^\s*([·✢✳✶✻✽*])\s+([A-Z][\w'\u00C0-\u017F-]*….*)$/;
  var VERBS = ['Accomplishing', 'Actualizing', 'Baking', 'Brewing', 'Calculating', 'Cerebrating', 'Churning', 'Clauding', 'Cogitating',
    'Combobulating', 'Computing', 'Concocting', 'Considering', 'Contemplating', 'Cooking', 'Crafting', 'Crunching', 'Deliberating',
    'Doodling', 'Elucidating', 'Envisioning', 'Fermenting', 'Finagling', 'Forging', 'Frolicking', 'Hatching', 'Herding', 'Ideating',
    'Imagining', 'Incubating', 'Inferring', 'Kneading', 'Marinating', 'Meandering', 'Moseying', 'Mulling', 'Mustering', 'Noodling',
    'Percolating', 'Perusing', 'Philosophizing', 'Pondering', 'Pontificating', 'Processing', 'Puttering', 'Puzzling', 'Reticulating',
    'Ruminating', 'Schlepping', 'Simmering', 'Spelunking', 'Stewing', 'Synthesizing', 'Thinking', 'Tinkering', 'Transmuting', 'Vibing',
    'Whirring', 'Wibbling', 'Working', 'Wrangling', 'Zesting'];
  var fallbackVerb = null;

  function terminalStatusLine() {
    var terminal = currentTerminal();
    var buffer = terminal && terminal.buffer && terminal.buffer.active;
    if (!buffer) { return null; }
    var bottom = buffer.baseY + buffer.cursorY;
    for (var row = Math.min(buffer.length - 1, buffer.baseY + terminal.rows - 1); row >= Math.max(0, bottom - terminal.rows); row -= 1) {
      var line = buffer.getLine(row);
      var match = line && line.translateToString(true).match(SPINNER);
      if (match) {
        var text = match[2].replace(/\s*·\s*esc to interrupt/i, '').replace(/\(\s*esc to interrupt\s*\)/i, '').replace(/\s+/g, ' ').trim();
        return { glyph: match[1], text: text };
      }
    }
    return null;
  }

  // ---------- 流式输出 ----------
  // Claude Code 一段文字写完才写进记录文件，但终端里是边生成边画的。正在工作时，把终端里状态行上面那段
  // 还没进记录的“⏺ …”文字先显示出来（纯文字），记录里有了就换成正式排好版的那条。
  var BULLET = /^\s*[⏺●]\s?/;
  // 工具那一块的开头。⏺ 在工具运行时会一闪一闪，灭的时候只剩缩进，所以不带 ⏺ 的也要认：
  //   Bash(…)、Read(…)、Web Search(…)、MCP 的“服务 - 工具 (MCP)(…)”
  //   连续的读文件、搜索会折成一行：Read 3 files、Searching for 2 patterns, reading 1 file…、Listed 1 directory
  //   以及后面带 (ctrl+o to expand) 的各种摘要
  var TOOL_HEAD = new RegExp('^\\s{0,3}[⏺●]?\\s*(?:'
    + '[A-Z][\\w.:-]*(?: [A-Z][\\w.:-]*)?\\(' // Bash(…)、Web Search(…)
    + '|[a-z][\\w.]*[-:][\\w.:-]*\\(' // 小写的 MCP 名字：claude-in-chrome:computer(…)
    + '|.*\\(MCP\\)' // 服务 - 工具 (MCP)(…)
    // 折起来的一串工具调用：Read 3 files、Searching for 2 patterns…、Called claude-in-chrome 4 times、Ran 2 shell commands
    + '|(?:Read|Reading|Searched|Searching|Listed|Listing|Called|Calling|Ran|Running|Edited|Editing|Wrote|Writing|Made|Making|Recalled|Recalling|Updated|Updating|Fetched|Fetching|Published|Publishing|Thought)'
    + '\\s+(?:for\\s+)?(?:\\d|[\\w.]+[-:][\\w.:-]+|.*…\\s*$|.*\\((?:ctrl|⌃)\\+))');
  var EXPAND_HINT = /\((?:ctrl|⌃)\+[a-z] to (?:expand|see)/i;
  var PROMPT_LINE = /^\s*[>❯]\s/; // 你发的话：再往上就是上一轮了

  // 只比字母和数字：终端里画出来的表格、链接、引用、列表符号和记录里的 markdown 写法不一样
  function lettersOnly(text) {
    try { return String(text || '').replace(/[^\p{L}\p{N}]+/gu, ''); } catch (e) { return String(text || '').replace(/[\s*_`#>|~\-│─┼├┤┌┐└┘▎•\[\]()]+/g, ''); }
  }

  function toolish(line) { return TOOL_HEAD.test(line) || EXPAND_HINT.test(line) || /^\s*⎿/.test(line); }

  var liveHold = { text: '', at: 0 };

  // 转圈那一行上面最近的一块是什么：{ kind: 'text', text } 是 Claude 正在写（或刚写完）的文字；
  // 'tool' 是工具调用或它的输出；'none' 是往上直接到了你发的话；null 是没认出来（正在重画）。
  function scanLive() {
    var terminal = currentTerminal();
    var buffer = terminal && terminal.buffer && terminal.buffer.active;
    if (!buffer) { return null; }
    var rows = [];
    // 一段很长、开头已经滚出屏幕的话，往回多看一些
    var bottom = Math.min(buffer.baseY + terminal.rows, buffer.length);
    for (var row = Math.max(0, bottom - terminal.rows - 300); row < bottom; row += 1) {
      var line = buffer.getLine(row);
      if (!line) { continue; }
      var text = line.translateToString(true);
      if (line.isWrapped && rows.length) { rows[rows.length - 1] += text; } else { rows.push(text); } // 折行拼回去
    }
    var spinner = -1;
    for (var i = rows.length - 1; i >= Math.max(0, rows.length - terminal.rows - 5); i -= 1) { if (SPINNER.test(rows[i])) { spinner = i; break; } }
    if (spinner < 0) { return null; }
    for (var j = spinner - 1; j >= 0; j -= 1) {
      var current = rows[j];
      if (!current.trim()) { continue; }
      if (PROMPT_LINE.test(current)) { return { kind: 'none' }; }
      if (toolish(current)) { return { kind: 'tool' }; } // 离转圈最近的是工具：Claude 现在没在写字
      if (BULLET.test(current)) {
        var block = rows.slice(j, spinner).map(function (line, index) {
          return index === 0 ? line.replace(BULLET, '') : line.replace(/^ {2}/, '');
        }).join('\n').replace(/\s+$/, '');
        return block.trim() ? { kind: 'text', text: block } : null;
      }
    }
    return null; // 没找到开头
  }

  function inTranscript(block) {
    var head = lettersOnly(block).slice(0, 40);
    if (!head) { return true; }
    // 最近 40 条里的文字：这一轮的，以及刚结束的上一轮
    for (var k = view.order.length - 1, seen = 0; k >= 0 && seen < 40; k -= 1, seen += 1) {
      var item = view.items.get(view.order[k]);
      if (item && item.kind === 'text' && lettersOnly(item.text).indexOf(head) >= 0) { return true; }
    }
    return false;
  }

  function liveText() {
    if (view.status !== 'busy') { liveHold.text = ''; return ''; }
    var found = scanLive();
    var block = '';
    if (found && found.kind === 'text') {
      liveHold = { text: found.text, at: Date.now() };
      block = found.text;
    } else if (found && found.kind === 'none') {
      liveHold.text = '';
    } else {
      // 写完一段接着调工具（记录要过一会儿才读到），或者画面正在重画：接着显示刚才那段，
      // 直到记录里有了它（最多 5 秒），免得中间空一下又出现
      block = Date.now() - liveHold.at < (found ? 5000 : 1500) ? liveHold.text : '';
    }
    return block && !inTranscript(block) ? block : '';
  }

  function syncWorking() {
    if (parts.live) {
      var live = liveText();
      if (parts.live.textContent !== live) { parts.live.textContent = live; }
      if (parts.live.hidden !== !live) { parts.live.hidden = !live; }
    }
    if (!parts.workingText || !parts.workingText.isConnected) { fallbackVerb = null; return; }
    var status = terminalStatusLine();
    if (!status) {
      fallbackVerb = fallbackVerb || VERBS[Math.floor(Math.random() * VERBS.length)] + '…';
      status = { glyph: '✻', text: fallbackVerb };
    }
    if (parts.workingText.textContent !== status.text) { parts.workingText.textContent = status.text; }
    if (parts.workingGlyph.textContent !== status.glyph) { parts.workingGlyph.textContent = status.glyph; }
  }

  // ---------- 后台任务：列表和详情在右边侧栏（side.js），这里只有输入框上面那一条 ----------
  function openTask(id) {
    if (L.side) { L.side.open('tasks', id); }
  }

  function syncTodoBar() {
    if (!L.todos) { return; }
    if (!parts.todoSlot.firstChild) { parts.todoSlot.appendChild(L.todos.mini); }
    // 右边的待办页开着就不用再列一遍；数据还是上一个会话的也先不显示
    L.todos.showMini(Boolean(L.side && !L.side.showingTodos() && L.side.tasksFor() === (ui.pageTabKey() || (L.currentSessionId && L.currentSessionId()) || '')));
  }

  function syncTasksBar() {
    if (!parts.tasksBar) { return; }
    syncTodoBar();
    var tasks = L.side && L.side.tasksFor() === (ui.pageTabKey() || (L.currentSessionId && L.currentSessionId()) || '') ? L.side.tasks() : [];
    // 跑完的命令、跑完的前台子智能体都在对话里了；条子只在有东西在跑、或最近 10 分钟内有后台任务结束时显示
    var running = tasks.filter(function (task) { return task.status === 'running'; }).length;
    var recent = tasks.filter(function (task) { return (task.kind === 'command' || task.background) && task.endedAt && Date.now() - task.endedAt < 600000; }).length;
    var agents = tasks.filter(function (task) { return task.status === 'running' && task.kind !== 'command'; }).length;
    var text = running ? [agents ? agents + ' 个子智能体' : '', running - agents ? running - agents + ' 个后台命令' : ''].filter(Boolean).join('、') + '在运行' : recent ? '后台任务 · ' + recent + ' 个刚结束' : '';
    parts.tasksBar.hidden = !text;
    parts.tasksBar.classList.toggle('lr-active', running > 0);
    var showing = Boolean(L.side && L.side.showingTasks());
    if (parts.tasksBar.dataset.text !== text + showing) {
      parts.tasksBar.dataset.text = text + showing;
      parts.tasksBar.setAttribute('aria-expanded', String(showing));
      parts.tasksBar.replaceChildren(svg('layers', 15), el('span', { text: text }), el('span', { class: 'lr-tasks-all', text: showing ? '收起' : '查看' }));
    }
  }
  window.addEventListener('local-side-tasks', function () { syncTasksBar(); });

  // ---------- Claude 让你选择的时候（权限确认、提问、计划确认、/model 之类的菜单） ----------
  // 直接读终端里 Claude 画的选择菜单（有 ❯ 指着的那组编号选项），在这里画成按钮；点按钮就发和在终端里一样的按键：
  // 上下方向键走到那一项，再回车。“Type something / Other”这种要自己写的，走过去以后在输入框里写，发送即提交。
  var OPTION = /^\s*([❯›>]\s*)?(\d{1,2})[.)]\s+(\S.*?)\s*$/;
  var RULE = /^\s*[─━═╌┄╭╰┌└-]{6,}/;
  var FREE_TEXT = /^(type something|other)\b/i;
  var promptState = { signature: '', prompt: null, busyUntil: 0 };

  function screenLines(terminal) {
    var buffer = terminal.buffer && terminal.buffer.active;
    if (!buffer) { return []; }
    var lines = [];
    for (var row = buffer.baseY; row < buffer.baseY + terminal.rows && row < buffer.length; row += 1) {
      var line = buffer.getLine(row);
      // 终端太窄、自动折到下一行的（手机上常见）：接回上一行，不然折下来的半截会被当成新的一行
      if (line && line.isWrapped && lines.length) {
        lines[lines.length - 1] += line.translateToString(true).replace(/[│┃]\s*$/, '').replace(/\s+$/, '');
        continue;
      }
      // 边框（│ … │）去掉，缩进留着：靠缩进分出选项下面的说明
      lines.push((line ? line.translateToString(true) : '').replace(/^(\s*)[│┃]/, '$1 ').replace(/[│┃]\s*$/, '').replace(/\s+$/, ''));
    }
    return lines;
  }

  function indentOf(line) { return line.match(/^\s*/)[0].length; }

  function parsePrompt(lines) {
    var at = -1;
    for (var i = lines.length - 1; i >= 0; i -= 1) {
      var hit = lines[i].match(OPTION);
      if (hit && hit[1]) { at = i; break; }
    }
    if (at < 0) { return null; }
    var optionIndent = indentOf(lines[at].replace(/[❯›>]/, ' '));
    function member(line) {
      if (OPTION.test(line)) { return true; }
      return line.trim() !== '' && !RULE.test(line) && indentOf(line) > optionIndent + 1; // 选项下面的说明
    }
    var start = at;
    var end = at;
    while (start > 0 && member(lines[start - 1])) { start -= 1; }
    while (end < lines.length - 1 && member(lines[end + 1])) { end += 1; }
    while (start < at && !OPTION.test(lines[start])) { start += 1; }
    var options = [];
    for (var row = start; row <= end; row += 1) {
      var match = lines[row].match(OPTION);
      if (match) {
        options.push({ n: Number(match[2]), label: match[3], selected: Boolean(match[1]), detail: [] });
      } else if (options.length) {
        options[options.length - 1].detail.push(lines[row].trim());
      }
    }
    if (options.length < 2 || options[0].n !== 1 || options.some(function (option, index) { return option.n !== index + 1; })) { return null; }
    // 问题：选项上面的几行，到分隔线为止
    var question = [];
    for (var up = start - 1; up >= 0 && question.length < 14; up -= 1) {
      if (RULE.test(lines[up])) { break; }
      question.unshift(lines[up]);
    }
    var text = question.join('\n').replace(/^\s*\n+|\n+\s*$/g, '').replace(/\n\s*\n(\s*\n)+/g, '\n\n');
    var lead = Math.min.apply(null, text.split('\n').filter(function (line) { return line.trim(); }).map(indentOf).concat([99]));
    text = text.split('\n').map(function (line) { return line.slice(Math.min(lead, indentOf(line))); }).join('\n');
    var hint = '';
    for (var down = end + 1; down < lines.length; down += 1) {
      if (lines[down].trim() && !RULE.test(lines[down])) { hint = lines[down].trim(); break; }
    }
    return { question: text, options: options, hint: hint };
  }

  function pressKeys(keys) {
    var terminal = currentTerminal();
    if (!terminal) { ui.toast('终端还没连上，稍后再试'); return; }
    keys.forEach(function (key, index) {
      setTimeout(function () { typeInto(terminal, function () { terminal.input(key, true); }); }, index * 40);
    });
    [150, 400, 900].forEach(function (ms) { setTimeout(syncPrompt, keys.length * 40 + ms); });
  }

  function choose(option) {
    var prompt = promptState.prompt;
    var terminal = currentTerminal();
    if (!prompt || !terminal || Date.now() < promptState.busyUntil) { return; }
    var from = prompt.options.findIndex(function (item) { return item.selected; });
    var to = prompt.options.indexOf(option);
    var app = terminal.modes && terminal.modes.applicationCursorKeysMode;
    var key = to > from ? (app ? '\x1bOB' : '\x1b[B') : (app ? '\x1bOA' : '\x1b[A');
    var keys = [];
    for (var step = 0; step < Math.abs(to - from); step += 1) { keys.push(key); }
    promptState.busyUntil = Date.now() + 700;
    if (FREE_TEXT.test(option.label)) {
      // 自己写回答：走到这一项，回答在下面的输入框里写，发送就提交
      pressKeys(keys);
      promptState.freeText = true;
      setPromptMin(true); // 手机上收起面板，露出输入框
      parts.input.placeholder = '写下你的回答，发送即提交';
      parts.input.focus();
      return;
    }
    keys.push('\r');
    pressKeys(keys);
  }

  function showDialog(dialog) {
    if (!promptState.view) {
      promptState.view = L.createDialog({
        terminal: currentTerminal,
        write: function (text) { var terminal = currentTerminal(); if (terminal) { typeInto(terminal, function () { terminal.input(text, true); }); } },
        refresh: syncPrompt,
        toTerminal: function () { setOpen(false); },
      });
    }
    promptState.dialogAt = Date.now();
    var signature = 'dialog' + L.printDialog(dialog);
    if (signature === promptState.signature) { return; }
    promptState.signature = signature;
    promptState.prompt = null;
    promptState.menuKey = '';
    var opened = !promptState.dialog;
    promptState.dialog = dialog;
    if (opened) {
      setPromptMin(false);
      parts.waiting.className = 'lr-waiting lr-dialog';
      parts.waiting.replaceChildren(promptState.view.node);
      parts.waiting.hidden = false;
      root.classList.add('lr-asking');
      // 命令已经送到了（弹窗就是它打开的），不再显示成待发送
      view.pending = view.pending.filter(function (entry) { return entry.text[0] !== '/'; });
      setTimeout(render, 0);
    }
    promptState.view.show(dialog);
    if (opened && !touch.matches && !parts.input.value) { promptState.view.node.focus({ preventScroll: true }); }
  }

  function hideDialog() {
    var closed = promptState.dialog;
    var choice = promptState.view.choice();
    var inside = promptState.view.node.contains(document.activeElement);
    promptState.dialog = null;
    promptState.dialogAt = Date.now();
    promptState.signature = null;
    promptState.view.hidden();
    parts.waiting.className = 'lr-waiting';
    parts.waiting.hidden = true;
    root.classList.remove('lr-asking');
    if (inside && !touch.matches) { parts.input.focus(); }
    clearTimeout(view.timer);
    view.timer = setTimeout(poll, 500); // 弹窗关掉后会在对话里留一行结果
    if (closed.title === 'Rewind') { settleRewind(closed, choice); }
  }

  function syncPrompt() {
    if (!parts.waiting || promptState.hold) { return; }
    var terminal = currentTerminal();
    var prompt = view.shown && terminal ? parsePrompt(screenLines(terminal)) : null;
    // /config、/model、/mcp 这类弹窗（见 dialog.js）。权限确认和提问也可能是编号选项，那些仍然用下面的选项菜单
    var asking = prompt && view.waitingFor !== 'dialog open';
    var dialog = view.shown && terminal && L.parseDialog && !asking ? L.parseDialog(terminal) : null;
    var rewind = !dialog && view.shown && terminal && asking && L.parseDialog ? L.parseDialog(terminal) : null; // 它的最后一步是编号选项，长得像提问
    if (rewind && rewind.title === 'Rewind') { dialog = rewind; }
    if (dialog) { showDialog(dialog); return; }
    if (promptState.dialog) { hideDialog(); }
    var waiting = view.status === 'waiting' && !(view.waitingFor === 'dialog open' && Date.now() - promptState.dialogAt < 2500); // 刚关掉的弹窗，状态还没跟上
    var signature = JSON.stringify([prompt, waiting && !prompt ? view.waitingFor : null]);
    if (signature === promptState.signature) { return; }
    // 换了一个菜单（不只是 ❯ 挪了一格）：重新弹出来
    var menuKey = prompt ? JSON.stringify([prompt.question, prompt.options.map(function (option) { return option.label; })]) : '';
    if (menuKey !== promptState.menuKey) { promptState.menuKey = menuKey; promptState.min = false; }
    promptState.signature = signature;
    promptState.prompt = prompt;
    if (!prompt) { parts.input.placeholder = '回复 Claude…'; promptState.freeText = false; }
    var go = el('button', { type: 'button', class: 'lr-waiting-go lr-quiet', text: '去终端', onclick: function () { setOpen(false); } });
    if (!prompt) {
      parts.waiting.hidden = !waiting;
      parts.waiting.classList.remove('lr-prompt');
      setPromptMin(false);
      parts.waiting.replaceChildren(el('div', { class: 'lr-waiting-text', text: view.waitingFor === 'dialog open' ? '终端里开着一个弹窗，这里认不出它的内容' : 'Claude 在等你确认' + (view.waitingFor ? '：' + view.waitingFor : '') }), go);
      return;
    }
    parts.waiting.hidden = false;
    parts.waiting.classList.add('lr-prompt');
    var handle = el('div', { class: 'lr-prompt-handle' }, [el('span')]);
    promptSwipe(handle);
    // 收起条上写问题的最后一行（“Do you want to proceed?” 这种），不写当前指着的选项，免得像是已经选了
    var asked = (prompt.question || '').split('\n').map(function (line) { return line.trim(); }).filter(Boolean).pop() || '';
    parts.waiting.replaceChildren.apply(parts.waiting, [ // replaceChildren 会把 null 当成文字“null”
      handle,
      // 收起后只剩这一条，点它再弹出来
      el('button', { type: 'button', class: 'lr-prompt-mini', onclick: function () { setPromptMin(false); } }, [
        el('span', { class: 'lr-prompt-mini-dot' }),
        el('span', { class: 'lr-prompt-mini-text', text: 'Claude 在等你选择' + (asked ? '：' + asked : '') }),
        el('span', { class: 'lr-prompt-mini-go', text: '展开' }),
      ]),
      prompt.question ? el('div', { class: 'lr-prompt-question', text: prompt.question }) : null,
      el('div', { class: 'lr-options' }, prompt.options.map(function (option) {
        return el('button', {
          type: 'button', class: 'lr-option' + (option.selected ? ' lr-current' : ''),
          onclick: function () { choose(option); },
        }, [
          el('span', { class: 'lr-option-n', text: String(option.n) }),
          el('span', { class: 'lr-option-main' }, [
            el('span', { class: 'lr-option-label', text: option.label }),
            option.detail.length ? el('span', { class: 'lr-option-detail', text: option.detail.join(' ') }) : null,
          ]),
        ]);
      })),
      el('div', { class: 'lr-prompt-foot' }, [
        el('span', { class: 'lr-prompt-hint', text: prompt.hint }),
        el('button', { type: 'button', class: 'lr-waiting-go lr-quiet lr-prompt-later', text: '先看看对话', onclick: function () { setPromptMin(true); } }),
        el('button', { type: 'button', class: 'lr-waiting-go lr-quiet', text: 'Esc', title: '和在终端里按 Esc 一样', onclick: function () { pressKeys(['\x1b']); } }),
        go,
      ]),
    ].filter(Boolean));
    setPromptMin(promptState.min);
  }

  // 手机：菜单面板收起（只剩输入框上方一条）或弹出。电脑上菜单本来就在输入框上方，不收。
  function setPromptMin(min) {
    promptState.min = Boolean(min) && !(root && root.classList.contains('lr-desk'));
    var asking = Boolean(promptState.prompt) && !parts.waiting.hidden && parts.waiting.classList.contains('lr-prompt');
    parts.waiting.classList.toggle('lr-min', asking && promptState.min);
    if (root) { root.classList.toggle('lr-asking', asking && !promptState.min); }
  }

  // 按住面板顶上的小横条往下拉：收起
  function promptSwipe(handle) {
    var startY = null;
    handle.addEventListener('touchstart', function (event) { startY = event.touches[0].clientY; }, { passive: true });
    handle.addEventListener('touchmove', function (event) {
      if (startY === null) { return; }
      var dy = event.touches[0].clientY - startY;
      parts.waiting.style.transform = dy > 0 ? 'translateY(' + dy + 'px)' : '';
      if (dy > 0) { event.preventDefault(); }
    }, { passive: false });
    function end(event) {
      if (startY === null) { return; }
      var dy = (event.changedTouches && event.changedTouches[0] ? event.changedTouches[0].clientY : startY) - startY;
      startY = null;
      parts.waiting.style.transform = '';
      if (dy > 60) { setPromptMin(true); }
    }
    handle.addEventListener('touchend', end);
    handle.addEventListener('touchcancel', end);
  }

  // 有自己界面的命令，不发给终端。返回是不是。
  function ownCommand(text) {
    if (/^\/(usage|cost|stats)$/.test(text) && L.usage) { L.usage.open(); return true; }
    if (/^\/(resume|continue)$/.test(text) && ui.openHistory) { ui.openHistory(); return true; }
    return false;
  }

  // 不经过输入框，直接发给 Claude 一段话（待办的“开始”）。能发返回 true
  function canSend() {
    var terminal = currentTerminal();
    var status = statusNow(); // 正看着终端时 view.status 不更新，用标签上的状态
    return Boolean(terminal && L.shellConnected() && status === 'idle' && !view.pending.length && !promptState.dialog && !promptState.prompt && !terminalInput(terminal));
  }
  // Claude 最后一句是问句：在等你回答
  function asking() {
    for (var index = view.order.length - 1; index >= 0; index -= 1) {
      var item = view.items.get(view.order[index]);
      if (item && item.kind === 'user') { return false; }
      if (item && item.kind === 'text') { return /[?？][\s*_`"'”’）)】]*$/.test(item.text.trim()); }
    }
    return false;
  }
  function sendText(text) {
    if (!canSend()) { return false; }
    var terminal = currentTerminal();
    typeInto(terminal, function () { terminal.paste(text); });
    setTimeout(function () { typeInto(terminal, function () { terminal.input('\r', true); }); }, 80);
    clearTimeout(view.timer);
    view.timer = setTimeout(poll, 400);
    return true;
  }

  // 写好的这段先不发，放进待办：Claude 做完手上的再做，不打断它
  function queueTodo() {
    var text = composed();
    if (!text.trim() || !L.todos) { return; }
    var draft = { text: parts.input.value, attached: attached, refs: refs };
    clearComposer(); // 马上清空：等存完再清，会把这期间接着打的字也清掉
    syncComposer();
    L.todos.add(text).then(function (how) {
      if (how === 'started') { ui.toast('Claude 空着，直接开始做了'); } else if (how === 'asking') { ui.toast('已加到待办。Claude 在等你回答，所以没有马上开始'); }
      if (how) { return; }
      // 没存成：放回输入框，后来又打的字接在后面
      parts.input.value = draft.text + (parts.input.value ? '\n' + parts.input.value : '');
      attached = draft.attached.concat(attached);
      refs = draft.refs.concat(refs);
      renderTray();
      autosize();
      saveDraft();
      syncComposer();
    });
  }

  function clearComposer() {
    parts.input.value = '';
    attached = [];
    refs = [];
    renderTray();
    autosize();
    saveDraft();
  }

  // 输入框、附件和引用合成要发出去的一段话
  function composed() {
    var text = parts.input.value.replace(/\s+$/, '');
    if (attached.length) { text = (text.trim() ? text + ' ' : '') + attached.map(escapeForShell).join(' '); }
    var sessions = refs.filter(function (ref) { return ref.kind !== 'quote'; });
    var quotes = refs.filter(function (ref) { return ref.kind === 'quote'; });
    if (sessions.length) { text = (text.trim() ? text + '\n' : '') + sessions.map(ui.sessionRefText).join('\n'); }
    if (quotes.length) { text = quotes.map(quoteText).join('\n\n') + (text.trim() ? '\n\n' + text : ''); }
    return text;
  }

  // Claude 在忙时，写好的话先进待办。斜杠指令、! 命令和回答选择菜单除外：它们不是一件要做的事
  function toTodo() {
    if (!L.todos || view.status !== 'busy' || promptState.dialog || promptState.prompt) { return false; }
    var text = composed().trim();
    return Boolean(text) && !/^(?:\/[a-z][\w:-]*(?:\s|$)|!)/i.test(text);
  }
  function enter() { if (toTodo()) { queueTodo(); } else { submit(); } }

  function submit() {
    var text = composed();
    if (!text.trim()) { return; }
    if (parts.slash) { parts.slash.close(); }
    if (promptState.dialog) { ui.toast('先处理或关掉上面的弹窗，再发消息'); return; }
    if (!attached.length && !refs.length && ownCommand(text.trim())) {
      parts.input.value = '';
      autosize();
      saveDraft();
      syncComposer();
      return;
    }
    // 回答选择菜单里“自己写”的那一项：不是一条新消息，不会出现在记录里，不显示成待发送的气泡
    if (!typeMessage(text, !(promptState.prompt && promptState.freeText))) { return; }
    clearComposer();
    promptState.freeText = false;
    render();
    toBottom(true);
    clearTimeout(view.timer);
    view.timer = setTimeout(poll, 400);
  }

  // 打进终端再按回车，和自己在终端里发一样：Claude 在忙时它会自己排队，做着手上的事就能看到
  function typeMessage(text, bubble) {
    var terminal = currentTerminal();
    if (!terminal || !L.shellConnected() || typeof terminal.input !== 'function') { ui.toast('终端还没连上，稍后再试'); return false; }
    typeInto(terminal, function () { terminal.paste(text); }); // 按终端的模式加上粘贴标记，多行也不会被当成回车
    setTimeout(function () { typeInto(terminal, function () { terminal.input('\r', true); }); }, 80);
    if (bubble) { view.pending.push({ text: text, at: Date.now() }); }
    return true;
  }
  // 待办里点“现在就发”：忙着也发。弹窗、选择菜单开着时打进去会变成选了一项，不发
  function canSendNow() { return Boolean(currentTerminal() && L.shellConnected() && !promptState.dialog && !promptState.prompt); }
  function sendNow(text) {
    if (!canSendNow() || !typeMessage(text, view.shown)) { return false; }
    if (view.shown) { render(); toBottom(true); }
    clearTimeout(view.timer);
    view.timer = setTimeout(poll, 400);
    return true;
  }
  function statusNow() { var tab = view.shown ? null : ui.currentTab && ui.currentTab(); return view.shown ? view.status : tab && tab.status; }
  // 最后一件事是你按了停止
  function interrupted() {
    var last = view.items.get(view.order[view.order.length - 1]);
    return Boolean(last && last.kind === 'note' && last.text === '已中断');
  }

  function interrupt() {
    var terminal = currentTerminal();
    if (!terminal || !L.shellConnected()) { ui.toast('终端还没连上'); return; }
    typeInto(terminal, function () { terminal.input('\x1b', true); }); // 和在终端里按 Esc 一样
  }

  // 阅读视图盖着终端时，终端不收键盘输入：不然焦点还在终端里时打的字会悄悄进了 Claude 的输入行，
  // 之后从输入框发送时连同它们一起发出去。只有这里发的内容临时放行。
  function typeInto(terminal, write) {
    var locked = terminal.options.disableStdin;
    terminal.options.disableStdin = false;
    try { write(); } finally { terminal.options.disableStdin = locked; }
  }

  function lockTerminals(locked) {
    terminals = terminals.filter(function (terminal) { return terminal.element && terminal.element.isConnected; });
    terminals.forEach(function (terminal) {
      if (terminal.options.disableStdin !== locked) { terminal.options.disableStdin = locked; }
      if (locked && terminal.textarea && document.activeElement === terminal.textarea) { terminal.textarea.blur(); }
    });
  }

  // 焦点不在任何输入框里（或还在被盖住的终端里）时打字：转到阅读视图的输入框，字直接出现在那里
  document.addEventListener('keydown', function (event) {
    if (!view.shown || !parts.input || event.metaKey || event.ctrlKey || event.altKey) { return; }
    if (event.key.length !== 1 && event.key !== 'Process' && event.key !== 'Enter' && event.key !== 'Backspace') { return; }
    var active = document.activeElement;
    if (active && active.closest && active.closest('#local-side')) { return; } // 右边侧栏（它的终端、按钮）里打字归它自己
    var inTerminal = active && active.closest && active.closest('.xterm');
    var editable = active && !inTerminal && (/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) || active.isContentEditable);
    if (editable || (active && root.contains(active) && active !== document.body && active.tagName !== 'BUTTON' && active.tagName !== 'DETAILS' && active.tagName !== 'SUMMARY')) { return; }
    if (event.key === 'Enter' || event.key === 'Backspace') { if (inTerminal) { event.preventDefault(); parts.input.focus(); } return; }
    if (inTerminal && event.key.length === 1) {
      // 终端自己会把这次按键吞掉（不会再输入到别处），这个字由这里补进输入框
      event.preventDefault();
      event.stopImmediatePropagation();
      parts.input.focus();
      if (!document.execCommand('insertText', false, event.key)) { parts.input.setRangeText(event.key, parts.input.selectionStart, parts.input.selectionEnd, 'end'); }
      autosize();
      syncComposer();
      return;
    }
    parts.input.focus();
  }, true);

  // 传完的文件路径接在输入框里已有的话后面
  // 传完（或本机复制的文件）：放进输入框上方的附件，发送时接在消息后面
  function deliver(paths) {
    paths.map(unescapePath).forEach(function (filePath) { if (attached.indexOf(filePath) < 0) { attached.push(filePath); } });
    renderTray();
    syncComposer();
    saveDraft();
    if (!touch.matches) { parts.input.focus(); }
  }

  function upload(list) {
    if (!ui.uploadFiles) { ui.toast('刷新页面后才能传文件'); return; }
    ui.uploadFiles(list, deliver);
    syncComposer();
  }

  function openAttach() {
    var box = parts.attach.getBoundingClientRect();
    ui.uploadMenu(deliver, { top: 'auto', right: 'auto', left: Math.round(box.left) + 'px', bottom: Math.round(window.innerHeight - box.top + 8) + 'px' }, function () { ui.pickSession(addRef); });
  }

  // ---------- 切换 ----------
  function setOpen(open) {
    view.open = open;
    try { localStorage.setItem(STORE, open ? 'reading' : 'terminal'); } catch (e) { /* 无痕模式 */ }
    sync();
    if (!open) {
      var terminal = currentTerminal();
      if (terminal) { terminal.scrollToBottom(); }
    }
  }

  // 编辑器（点路径打开的预览）是主程序画的，在阅读视图下面，打开时先把阅读视图藏起来。
  function editorOpen() {
    return Boolean(L.findInReact && L.findInReact(function (props) {
      return props && props.file && typeof props.file.path === 'string' && props.file.projectId && typeof props.onClose === 'function' ? true : null;
    }));
  }

  // 电脑上对齐 Shell 那一块（终端外面带边框的卡片），找不到就对齐整个工作区。手机上用样式里的位置。
  function place() {
    if (!root) { return; }
    root.classList.toggle('lr-desk', !touch.matches);
    if (touch.matches) {
      if (placed) { ['top', 'left', 'width', 'height'].forEach(function (name) { root.style[name] = ''; }); placed = ''; }
      return;
    }
    var terminal = currentTerminal();
    var panel = (terminal && terminal.element.closest('.bg-card')) || document.querySelector('.fixed.inset-0.flex.bg-background');
    if (!panel) { return; }
    var box = panel.getBoundingClientRect();
    if (!box.width || !box.height) { return; }
    var key = [box.top, box.left, box.width, box.height].map(Math.round).join(',');
    if (key === placed) { return; } // 每半秒都会调用，没变就不碰样式
    placed = key;
    root.style.top = Math.round(box.top) + 'px';
    root.style.left = Math.round(box.left) + 'px';
    root.style.width = Math.round(box.width) + 'px';
    root.style.height = Math.round(box.height) + 'px';
  }

  function sync() {
    var bar = document.getElementById('local-tabs');
    var button = document.getElementById('local-reader-toggle');
    if (bar && !button) {
      button = el('button', { type: 'button', id: 'local-reader-toggle', class: 'lt-reader', onclick: function () { setOpen(!view.open); } });
      var upload = bar.querySelector('.lt-upload');
      bar.insertBefore(button, upload || null);
    }
    var usable = !ui.homeOpen() && ui.workspaceTab() === 'shell' && Boolean(ui.pageTabKey() || (L.currentSessionId && L.currentSessionId()));
    if (button) {
      button.hidden = !usable;
      var label = view.open ? '切到终端' : '切到阅读视图';
      if (button.dataset.mode !== String(view.open)) {
        button.dataset.mode = String(view.open);
        button.replaceChildren(svg(view.open ? 'terminal' : 'chat', 18));
        button.title = label;
        button.setAttribute('aria-label', label);
      }
    }
    // 手机上编辑器是全屏的，在阅读视图下面；电脑上它在旁边，不用让
    var show = usable && view.open && !(touch.matches && editorOpen());
    if (!show && L.bootWaiting && L.bootWaiting('reader') && !L.bootWaiting('workspace')) { bootReady(); } // 主页、没有标签：用不上阅读视图
    document.documentElement.classList.toggle('local-reading', usable && view.open);
    if (show !== view.shown) {
      view.shown = show;
      if (show && !root) { build(); }
      if (root) { root.hidden = !show; }
      if (show) { place(); }
      if (show) {
        loadLibs();
        render();
        toBottom(false);
        poll();
      } else {
        clearTimeout(view.timer);
        view.timer = null;
        if (document.activeElement === parts.input) { parts.input.blur(); }
      }
      if (ui.syncUploadButton) { ui.syncUploadButton(); }
    }
    if (root) { root.classList.toggle('lr-dark', document.documentElement.classList.contains('dark')); }
    if (view.shown) { place(); }
    lockTerminals(view.shown); // 新开的终端（切了标签）也要锁上；收起阅读视图就放开
    if (view.shown) {
      syncComposer();
      syncWorking();
      syncPrompt();
      syncTasksBar();
      // 切了标签：马上读新标签的内容，不等上一个标签的下一轮
      var key = ui.pageTabKey() || null;
      var session = L.currentSessionId ? L.currentSessionId() : null;
      if (key !== view.key || (!key && session !== view.session)) {
        reset(key, session);
        view.ask += 1;
        view.asking = false;
        poll();
      } else if (!view.timer && !view.asking) { poll(); } // 从后台回来
    }
  }

  // 换地址（切标签、/clear 后跟到新会话）时马上同步一次，不等下一个 500 毫秒
  ['pushState', 'replaceState'].forEach(function (name) {
    var original = history[name];
    history[name] = function () {
      var result = original.apply(this, arguments);
      setTimeout(sync, 0);
      setTimeout(sync, 150); // 主程序换选中的会话要晚一点
      return result;
    };
  });
  window.addEventListener('popstate', function () { setTimeout(sync, 0); setTimeout(sync, 150); });

  document.addEventListener('visibilitychange', function () { if (!document.hidden) { sync(); poll(); } });
  setInterval(sync, 500);
  setInterval(function () { if (view.shown && view.status === 'busy') { syncWorking(); } }, 200); // 流式文字、计时更跟手
  window.addEventListener('resize', function () { if (view.shown) { place(); } });

  // ---------- 样式 ----------
  // 仿 Claude App：米白底、你的话在右边的浅色气泡里、Claude 的回答直接排在页面上（英文用衬线字体），工具调用收成一行。
  var style = document.createElement('style');
  style.textContent = [
    '#local-tabs .lt-reader { min-width: 36px; height: 34px; display: inline-flex; align-items: center; justify-content: center;',
    '  border: 0; background: transparent; color: inherit; border-radius: 8px; margin-left: auto; }',
    '#local-tabs .lt-reader + .lt-upload { margin-left: 0; }',
    '@media (pointer: coarse) { #local-tabs .lt-reader { min-width: 40px; height: 38px; } #local-tabs .lt-reader svg { width: 20px; height: 20px; } }',
    '#local-reader { --lr-bg: #faf9f5; --lr-fg: #141413; --lr-muted: #73726c; --lr-line: #e8e6dc; --lr-bubble: #f0eee6;',
    '  --lr-card: #ffffff; --lr-code: #f5f4ef; --lr-accent: #d97757; --lr-accent-fg: #ffffff; --lr-link: #2f6fb5; --lr-danger: #b4432b;',
    '  position: fixed; top: var(--local-tabs-h, 0px); left: 0; right: 0; bottom: var(--keyboard-height, 0px); z-index: 43;',
    '  display: flex; flex-direction: column; background: var(--lr-bg); color: var(--lr-fg);',
    '  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; -webkit-text-size-adjust: 100%; }',
    '#local-reader[hidden] { display: none; }',
    // CloudCLI 整页设了 antialiased：Mac 上的 Chrome、Safari 会把字画细、显得发灰（手机上不受这个设置影响，所以看着对比度更高）。
    // 阅读视图和右边侧栏改回系统默认的画法，电脑上的字和手机一样实。
    ':is(#local-reader, .lr-scope) { -webkit-font-smoothing: auto; -moz-osx-font-smoothing: auto; }',
    '#local-reader.lr-desk { bottom: auto; right: auto; z-index: 30; border-left: 1px solid var(--lr-line); }', // 电脑上只盖 Shell，位置由脚本设
    '#local-reader .lr-flash { animation: lr-flash 2.4s ease-out; border-radius: 10px; }',
    '@keyframes lr-flash { 0%, 45% { background: color-mix(in srgb, #d97757 24%, transparent); box-shadow: 0 0 0 6px color-mix(in srgb, #d97757 24%, transparent); } 100% { background: transparent; box-shadow: 0 0 0 6px transparent; } }',
    '#local-reader .lr-ref .lr-att-thumb { background: color-mix(in srgb, #d97757 16%, transparent); color: #d97757; }',
    '#local-reader.lr-drop.lr-drop-session::after { content: "松开就引用这个会话，Claude 可以和它对话"; }',
    '#local-reader.lr-drop::after { content: "松开就添加为附件"; position: absolute; inset: 8px; border: 2px dashed var(--lr-accent); border-radius: 16px;',
    '  display: flex; align-items: center; justify-content: center; background: color-mix(in srgb, var(--lr-bg) 85%, transparent); color: var(--lr-fg);',
    '  font-size: 15px; pointer-events: none; z-index: 3; }',
    '#local-reader.lr-dark { --lr-bg: #262624; --lr-fg: #f5f4ee; --lr-muted: #a6a39a; --lr-line: #3a3936; --lr-bubble: #141413;',
    '  --lr-card: #30302e; --lr-code: #2c2b28; --lr-link: #7fb0e8; --lr-danger: #e0826b; }',
    '#local-reader .lr-icon { display: inline-flex; flex: none; }',
    '#local-reader .lr-scroll { flex: 1; min-height: 0; overflow-x: hidden; overflow-y: auto; touch-action: pan-y pinch-zoom; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; }',
    '#local-reader .lr-scroll.lr-pinning { overflow-anchor: none; }',
    '#local-reader .lr-column { max-width: 760px; margin: 0 auto; padding: 16px 16px 24px; }',
    '#local-reader .lr-list { display: flex; flex-direction: column; }',
    '#local-reader .lr-item { margin-top: 14px; }',
    '#local-reader .lr-hidden { display: none; }',
    // 你的话
    '#local-reader .lr-user { display: flex; flex-direction: column; align-items: flex-end; margin-top: 22px; }',
    '#local-reader .lr-bubble { max-width: 85%; background: var(--lr-bubble); border-radius: 18px; padding: 10px 14px; font-size: 16px; line-height: 1.5;',
    '  white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; -webkit-user-select: text; }',
    '#local-reader .lr-user { position: relative; }',
    '#local-reader .lr-acts { position: absolute; top: 100%; right: 2px; z-index: 2; display: flex; padding-top: 2px; opacity: 0; pointer-events: none; user-select: none; -webkit-user-select: none; transition: opacity .12s; }',
    '#local-reader .lr-user:hover .lr-acts, #local-reader .lr-acts:focus-within { opacity: 1; pointer-events: auto; }',
    '#local-reader:not(.lr-desk) .lr-acts, #local-reader.lr-desk .lr-more-btn { display: none; }',
    '#local-reader .lr-line { width: 100%; display: flex; align-items: center; justify-content: flex-end; gap: 4px; }',
    '#local-reader .lr-act { display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 9px; border: 1px solid var(--lr-line); border-radius: 8px; background: var(--lr-bg); color: var(--lr-muted); font: inherit; font-size: 12px; cursor: pointer; }',
    '#local-reader .lr-act:hover { color: var(--lr-fg); border-color: var(--lr-accent); }',
    '#local-reader .lr-quote { max-width: min(340px, 85%); }',
    '#local-reader .lr-quote-open { display: block; width: 100%; height: 52px; padding: 6px 14px 6px 11px; border: 1px solid var(--lr-line); border-left: 3px solid var(--lr-accent); border-radius: 10px; background: var(--lr-bg); color: var(--lr-muted); font: inherit; font-size: 13px; line-height: 1.45; text-align: left; cursor: pointer; overflow: hidden; }',
    '#local-reader .lr-quote-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; white-space: pre-line; overflow-wrap: anywhere; }',
    '#local-reader .lr-quote-sent { max-width: min(560px, 85%); }',
    '#local-reader .lr-quote-sent .lr-quote-open { height: auto; }',
    '#local-reader .lr-quote-sent.lr-quote-full .lr-quote-text { display: block; }',
    '.lr-quote-btn { position: fixed; z-index: 60; display: inline-flex; align-items: center; gap: 5px; height: 30px; padding: 0 12px; border: 0; border-radius: 9px; background: #141413; color: #faf9f5; font: 13px/1 system-ui, sans-serif; cursor: pointer; box-shadow: 0 4px 16px rgb(0 0 0 / .25); }',
    '.dark .lr-quote-btn { background: #f5f4ee; color: #141413; }',
    '.lr-quote-btn[hidden] { display: none; }',
    '@media (pointer: coarse) { .lr-quote-btn { height: 38px; padding: 0 16px; font-size: 15px; } }',
    '#local-reader .lr-slash { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 14px; }',
    '#local-reader .lr-images { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; margin-bottom: 6px; }',
    '#local-reader .lr-images img { max-width: 160px; max-height: 160px; border-radius: 12px; object-fit: cover; }',
    '#local-reader .lr-image-large { padding: 24px; border-radius: 12px; background: var(--lr-bubble); color: var(--lr-muted); }',
    '#local-reader .lr-tag { margin-top: 4px; font-size: 12px; color: var(--lr-muted); background: none; border: 0; padding: 0; }',
    '#local-reader .lr-tag-link { color: var(--lr-link); text-decoration: underline; }',
    '#local-reader .lr-faded .lr-bubble { opacity: .6; }',
    // Claude 的回答
    '#local-reader .lr-md { font-family: ui-serif, Georgia, "Times New Roman", "PingFang SC", "Hiragino Sans GB", serif; font-size: 16.5px; line-height: 1.7;',
    '  overflow-wrap: anywhere; user-select: text; -webkit-user-select: text; }',
    '#local-reader .lr-plain { white-space: pre-wrap; }',
    '#local-reader .lr-md > :first-child { margin-top: 0; }',
    '#local-reader .lr-md > :last-child { margin-bottom: 0; }',
    '#local-reader .lr-md p, #local-reader .lr-md ul, #local-reader .lr-md ol, #local-reader .lr-md blockquote { margin: 0 0 .8em; }',
    '#local-reader .lr-md ul, #local-reader .lr-md ol { padding-left: 1.4em; }',
    '#local-reader .lr-md ul { list-style: disc; } #local-reader .lr-md ol { list-style: decimal; }', // 主程序的样式把列表符号清掉了
    '#local-reader .lr-md ul ul { list-style: circle; }',
    '#local-reader .lr-md li { margin: .25em 0; }',
    '#local-reader .lr-md h1, #local-reader .lr-md h2, #local-reader .lr-md h3, #local-reader .lr-md h4 { font-weight: 600; line-height: 1.35; margin: 1.1em 0 .5em; }',
    '#local-reader .lr-md h1 { font-size: 1.35em; } #local-reader .lr-md h2 { font-size: 1.2em; } #local-reader .lr-md h3, #local-reader .lr-md h4 { font-size: 1.05em; }',
    '#local-reader .lr-md strong { font-weight: 600; }',
    '#local-reader .lr-md a { color: var(--lr-link); text-decoration: underline; text-underline-offset: 2px; }',
    '#local-reader .lr-md blockquote { border-left: 3px solid var(--lr-line); padding-left: 12px; color: var(--lr-muted); }',
    '#local-reader .lr-md hr { border: 0; border-top: 1px solid var(--lr-line); margin: 1.2em 0; }',
    '#local-reader .lr-md code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .85em; background: var(--lr-code);',
    '  border: 1px solid var(--lr-line); border-radius: 5px; padding: .05em .3em; }',
    ':is(#local-reader, .lr-scope) :is(.lr-io-text, .lr-pre) .lr-path { text-decoration: underline dotted; text-underline-offset: 3px; cursor: pointer; }',
    ':is(#local-reader, .lr-scope) :is(.lr-io-text, .lr-pre) .lr-path:hover { color: var(--lr-link); }',
    '#local-reader .lr-md .lr-path { text-decoration: underline dotted; text-underline-offset: 3px; cursor: pointer; }',
    '#local-reader .lr-code { margin: 0 0 .9em; border: 1px solid var(--lr-line); border-radius: 10px; overflow: hidden; background: var(--lr-code); }',
    '#local-reader .lr-code-bar { display: flex; align-items: center; justify-content: space-between; padding: 4px 6px 4px 12px; font: 12px ui-monospace, Menlo, monospace;',
    '  color: var(--lr-muted); border-bottom: 1px solid var(--lr-line); }',
    '#local-reader .lr-code-copy { display: inline-flex; align-items: center; gap: 4px; border: 0; background: none; color: inherit; font: inherit; padding: 4px 6px; }',
    '#local-reader .lr-md { overflow-wrap: anywhere; }',
    '#local-reader .lr-code pre { margin: 0; padding: 10px 12px; overflow-x: auto; font-size: 13px; line-height: 1.55; }',
    '#local-reader .lr-code pre code { display: block; background: none; border: 0; padding: 0; font-size: 13px; line-height: inherit; white-space: pre; }',
    '#local-reader .lr-table { overflow-x: auto; margin: 0 0 .9em; }',
    '#local-reader .lr-md table { border-collapse: collapse; font-size: .9em; }',
    '#local-reader .lr-md th, #local-reader .lr-md td { border: 1px solid var(--lr-line); padding: 6px 10px; text-align: left; vertical-align: top; }',
    '#local-reader .lr-md th { background: var(--lr-code); font-weight: 600; }',
    '#local-reader .lr-error { color: var(--lr-danger); }',
    // 工具、思考、说明
    '#local-reader .lr-thinking { font-size: 13px; color: var(--lr-muted); }',
    '#local-reader .lr-tool { font-size: 14px; color: var(--lr-muted); }',
    '#local-reader .lr-tool + .lr-tool, #local-reader .lr-thinking + .lr-tool, #local-reader .lr-tool + .lr-thinking { margin-top: 6px; }',
    '#local-reader .lr-tool summary { display: flex; align-items: center; gap: 8px; list-style: none; cursor: pointer; min-height: 28px; }',
    '#local-reader .lr-tool summary::-webkit-details-marker { display: none; }',
    '#local-reader .lr-tool-row { display: flex; align-items: center; gap: 8px; min-height: 28px; }',
    '#local-reader .lr-tool + .lr-event, #local-reader .lr-event + .lr-tool, #local-reader .lr-event + .lr-event { margin-top: 6px; }',
    '#local-reader .lr-event-md { font-size: 15px; color: var(--lr-fg); padding: 8px 12px; background: var(--lr-code); border: 1px solid var(--lr-line); border-radius: 8px;',
    '  max-height: 420px; overflow: auto; }',
    '#local-reader .lr-event .lr-tool-summary { font-family: inherit; font-size: 13.5px; }',
    '#local-reader .lr-tool-label { flex: 0 1 auto; min-width: 0; overflow-wrap: anywhere; color: var(--lr-fg); opacity: .85; }', // 太长就折行：不肯缩短的话会把整个对话撑宽，手机上一滑就全跟着跑
    '#local-reader .lr-tool-summary { flex: 0 9999 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;',
    '  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; }',
    '#local-reader .lr-tool summary > .lr-icon:last-child { transition: transform .15s; }',
    '#local-reader .lr-tool[open] summary > .lr-icon:last-child { transform: rotate(90deg); }',
    '#local-reader .lr-tool.lr-failed .lr-tool-label { color: var(--lr-danger); }',
    '#local-reader .lr-tool.lr-running summary > .lr-icon:first-child { color: var(--lr-accent); animation: lr-pulse 1.2s ease-in-out infinite; }',
    '#local-reader .lr-tool-body { margin: 6px 0 4px 23px; display: flex; flex-direction: column; gap: 6px; }',
    '#local-reader .lr-tool summary > .lr-icon:last-child { opacity: .55; }', // 箭头紧跟在文字后面，淡一点
    '#local-reader .lr-tool summary:hover > .lr-icon:last-child, #local-reader .lr-tool[open] summary > .lr-icon:last-child { opacity: 1; }',
    '#local-reader .lr-tool summary:hover .lr-tool-label { opacity: 1; }',
    // 工具点开的卡片：和页面同色调的浅底，IN / OUT 两栏
    '#local-reader .lr-io { border: 1px solid var(--lr-line); border-radius: 10px; background: var(--lr-code); overflow: hidden; }',
    '#local-reader .lr-io-row { display: grid; grid-template-columns: 40px minmax(0, 1fr); align-items: start; padding: 8px 10px 8px 0; }',
    '#local-reader .lr-io-row + .lr-io-row { border-top: 1px solid var(--lr-line); }',
    '#local-reader .lr-io-tag { padding-top: 2px; text-align: center; font: 600 10px/16px ui-monospace, Menlo, monospace; letter-spacing: .06em; color: var(--lr-muted); opacity: .8; }',
    '#local-reader .lr-io-text { margin: 0; max-height: 300px; overflow: auto; font: 12.5px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace;',
    '  white-space: pre-wrap; overflow-wrap: anywhere; color: var(--lr-fg); opacity: .88; user-select: text; -webkit-user-select: text; }',
    '#local-reader .lr-io-error .lr-io-text { color: var(--lr-danger); opacity: 1; }',
    '#local-reader .lr-io-wait { font-size: 13px; color: var(--lr-muted); padding-top: 1px; }',
    '#local-reader .lr-group-icon { display: inline-flex; }',
    '#local-reader .lr-group.lr-running .lr-group-icon { color: var(--lr-accent); animation: lr-pulse 1.2s ease-in-out infinite; }',
    '#local-reader .lr-group.lr-failed .lr-tool-label { color: var(--lr-danger); }',
    '#local-reader .lr-group-body { margin: 4px 0 2px 7px; padding-left: 15px; border-left: 1px solid var(--lr-line); display: flex; flex-direction: column; gap: 2px; }',
    '#local-reader .lr-group-body .lr-tool + .lr-tool { margin-top: 0; }',
    '#local-reader .lr-pre { margin: 0; padding: 8px 10px; background: var(--lr-code); border: 1px solid var(--lr-line); border-radius: 8px; max-height: 320px; overflow: auto;',
    '  font: 12.5px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--lr-fg); user-select: text; -webkit-user-select: text; }',
    '#local-reader .lr-output { color: var(--lr-muted); }',
    '#local-reader .lr-muted { color: var(--lr-muted); font-size: 13px; }',
    '#local-reader .lr-turn { display: flex; align-items: center; gap: 6px; margin-top: 14px; font-size: 12.5px; color: var(--lr-muted); }',
    '#local-reader .lr-turn-mark { color: var(--lr-accent); }',
    '#local-reader .lr-hint { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 4px 10px; margin-top: 16px; font-size: 12.5px; color: var(--lr-muted); }',
    '#local-reader .lr-hint-btn { border: 1px solid var(--lr-line); border-radius: 999px; background: none; color: var(--lr-fg); font: inherit; font-size: 12px; padding: 2px 10px; cursor: pointer; }',
    '#local-reader .lr-hint-btn:hover { background: var(--lr-card); }',
    '#local-reader .lr-note { margin-top: 18px; text-align: center; font-size: 12.5px; color: var(--lr-muted); }',
    '#local-reader details.lr-note summary { cursor: pointer; }',
    '#local-reader details.lr-note .lr-pre { text-align: left; margin-top: 6px; }',
    '#local-reader .lr-more { display: block; margin: 0 auto 8px; border: 1px solid var(--lr-line); background: var(--lr-card); color: var(--lr-muted);',
    '  border-radius: 999px; padding: 6px 14px; font-size: 13px; }',
    '#local-reader .lr-more[hidden], #local-reader .lr-note[hidden], #local-reader .lr-empty[hidden] { display: none; }',
    '#local-reader .lr-working { display: flex; align-items: center; gap: 8px; margin-top: 16px; color: var(--lr-muted); font-size: 14px; }',
    '#local-reader .lr-working-text { font-variant-numeric: tabular-nums; }',
    '#local-reader .lr-tasks-bar { display: flex; align-items: center; gap: 8px; width: 100%; margin-bottom: 8px; padding: 7px 12px; border-radius: 12px; cursor: pointer;',
    '  border: 1px solid var(--lr-line); background: var(--lr-card); color: var(--lr-muted); font: inherit; font-size: 13px; text-align: left; }',
    '#local-reader .lr-tasks-bar[hidden] { display: none; }',
    '#local-reader .lr-bars { display: flex; gap: 8px; } #local-reader .lr-bars .lr-tasks-bar { flex: 1 1 0; min-width: 0; white-space: nowrap; }',
    '#local-reader .lr-bar-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }',
    '#local-reader .lr-now[hidden] { display: none; }',
    '#local-reader .lr-tasks-bar.lr-active { color: var(--lr-fg); border-color: var(--lr-accent); }',
    '#local-reader .lr-tasks-bar.lr-active .lr-icon { color: var(--lr-accent); }',
    '#local-reader .lr-tasks-all { margin-left: auto; color: var(--lr-muted); }',
    '#local-reader .lr-task-link { align-self: flex-start; margin-top: 2px; border: 1px solid var(--lr-line); background: transparent; color: var(--lr-fg); border-radius: 999px; padding: 4px 12px; font: inherit; font-size: 13px; cursor: pointer; }',
    '#local-reader .lr-task-group { font-size: 12px; color: var(--lr-muted); margin-top: 4px; }',
    '#local-reader .lr-task-list { display: flex; flex-direction: column; gap: 6px; }',
    '#local-reader .lr-task-row { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--lr-line);',
    '  background: var(--lr-card); color: var(--lr-fg); font: inherit; text-align: left; cursor: pointer; }',
    '#local-reader .lr-task-row:hover { border-color: var(--lr-accent); }',
    '#local-reader .lr-task-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }',
    '#local-reader .lr-task-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '#local-reader .lr-task-sub { font-size: 12px; color: var(--lr-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '#local-reader .lr-task-status { flex: none; font-size: 12px; padding: 1px 8px; border-radius: 999px; background: var(--lr-line); color: var(--lr-muted); }',
    '#local-reader .lr-task-status.lr-running { color: var(--lr-accent); }',
    '#local-reader .lr-task-status.lr-failed { color: #e5484d; }',
    '#local-reader .lr-task-meta { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--lr-muted); flex-wrap: wrap; }',
    '#local-reader .lr-task-output { max-height: none; white-space: pre-wrap; }',
    '#local-reader .lr-task-transcript { display: flex; flex-direction: column; }',
    '#local-reader .lr-live { white-space: pre-wrap; overflow-wrap: anywhere; margin-top: 12px;',
    '  font-family: ui-serif, Georgia, "Times New Roman", "PingFang SC", "Hiragino Sans GB", serif; font-size: 16.5px; line-height: 1.7; }',
    '#local-reader .lr-live[hidden] { display: none; }',
    '#local-reader .lr-tag.lr-native { font-style: italic; }',
    '#local-reader .lr-spark { color: var(--lr-accent); font-size: 18px; display: inline-block; animation: lr-spin 2.4s linear infinite; }',
    '#local-reader .lr-empty { min-height: 50vh; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; }',
    '#local-reader .lr-empty-mark { width: 44px; height: 44px; }',
    '#local-reader .lr-empty-text { font-family: ui-serif, Georgia, "PingFang SC", serif; font-size: 24px; }',
    '#local-reader .lr-jump { position: absolute; left: 50%; transform: translateX(-50%); bottom: 132px; width: 36px; height: 36px; border-radius: 50%;',
    '  border: 1px solid var(--lr-line); background: var(--lr-card); color: var(--lr-fg); display: flex; align-items: center; justify-content: center;',
    '  box-shadow: 0 2px 8px rgb(0 0 0 / .12); }',
    '#local-reader .lr-jump[hidden] { display: none; }',
    '.lr-cover { position: fixed; inset: 0; z-index: 90; }',
    '.lr-thumb { flex: none; display: inline-flex; align-items: center; gap: 5px; max-width: 100%; width: 44px; height: 44px; padding: 0; border: 1px solid var(--lr-line); border-radius: 8px; overflow: hidden; background: var(--lr-code); color: var(--lr-muted); font: inherit; font-size: 12px; cursor: zoom-in; }',
    '.lr-thumb:hover { border-color: var(--lr-accent); } .lr-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }',
    '.lr-thumb.lr-thumb-file { width: auto; height: 28px; padding: 0 9px; cursor: pointer; } .lr-thumb span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '#local-reader .lr-lightbox { position: absolute; inset: 0; z-index: 8; background: rgb(0 0 0 / .85); display: flex; flex-direction: column; align-items: center;',
    '  justify-content: center; gap: 12px; padding: 24px; cursor: zoom-out; animation: lr-fade .15s ease; }',
    '#local-reader .lr-lightbox img { max-width: 100%; max-height: calc(100% - 40px); border-radius: 8px; box-shadow: 0 10px 40px rgb(0 0 0 / .5); }',
    '#local-reader .lr-lightbox-path { max-width: 100%; color: #d6d3cb; font: 12px/1.4 Menlo, monospace; overflow-wrap: anywhere; text-align: center; cursor: text; user-select: text; }',
    // 附件卡片：输入框上方一排（能横着滑），消息气泡上面也用同样的
    '#local-reader .lr-tray { display: flex; gap: 8px; overflow-x: auto; scrollbar-width: none; margin: 0 0 8px -4px; padding: 6px 6px 2px 0; }',
    '#local-reader .lr-tray[hidden] { display: none; }',
    '#local-reader .lr-tray::-webkit-scrollbar { display: none; }',
    '#local-reader .lr-shots { display: flex; flex-wrap: wrap; gap: 8px; }',
    '#local-reader .lr-shot { padding: 0; border: 1px solid var(--lr-line); border-radius: 10px; overflow: hidden; background: var(--lr-line); cursor: zoom-in;',
    '  min-width: 120px; min-height: 80px; max-width: 100%; display: flex; align-items: center; justify-content: center; color: var(--lr-muted); font: inherit; font-size: 12px; }',
    '#local-reader .lr-shot img { display: block; max-width: 100%; max-height: 280px; }',
    '#local-reader .lr-shot.lr-shot-gone { cursor: default; }',
    '#local-reader .lr-att-row.lr-tool-file { justify-content: flex-start; margin: 0; }',
    '#local-reader .lr-att-row { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-bottom: 6px; }',
    '#local-reader .lr-att { position: relative; flex: none; max-width: 240px; }',
    '#local-reader .lr-att-open { display: flex; align-items: center; gap: 9px; width: 100%; height: 52px; padding: 4px 12px 4px 4px; border-radius: 12px; cursor: pointer;',
    '  border: 1px solid var(--lr-line); background: var(--lr-bg); color: var(--lr-fg); font: inherit; text-align: left; }',
    '#local-reader .lr-att-open:hover { border-color: color-mix(in srgb, var(--lr-accent) 55%, var(--lr-line)); }',
    '#local-reader .lr-att-thumb { flex: none; width: 42px; height: 42px; border-radius: 8px; overflow: hidden; background: var(--lr-line);',
    '  display: flex; align-items: center; justify-content: center; color: var(--lr-muted); }',
    '#local-reader .lr-att-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }',
    '#local-reader .lr-att-thumb.lr-att-missing { opacity: .5; }',
    '#local-reader .lr-att-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; overflow: hidden; }',
    '#local-reader .lr-att-name { font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
    '#local-reader .lr-att-kind { font-size: 11.5px; color: var(--lr-muted); }',
    '#local-reader .lr-att-x { position: absolute; top: -6px; right: -6px; width: 22px; height: 22px; padding: 0; border-radius: 50%; cursor: pointer;',
    '  display: inline-flex; align-items: center; justify-content: center; border: 1px solid var(--lr-line); background: var(--lr-card); color: var(--lr-fg);',
    '  opacity: 0; box-shadow: 0 1px 4px rgb(0 0 0 / .2); }',
    '#local-reader .lr-att:hover .lr-att-x, #local-reader .lr-att-x:focus-visible { opacity: 1; }',
    '#local-reader:not(.lr-desk) .lr-att-x { opacity: 1; width: 26px; height: 26px; }',
    '#local-reader:not(.lr-desk) .lr-tray .lr-att-open { padding-right: 22px; }',
    // 输入框
    // 电脑上铺满 Shell 那一块：中文一行装得下的字比英文少，代码、表格也要宽度；只留左右边距
    '#local-reader.lr-desk .lr-column { max-width: none; padding: 20px 40px 24px; }',
    '#local-reader.lr-desk .lr-composer { max-width: none; padding-left: 40px; padding-right: 40px; }',
    '#local-reader.lr-desk .lr-bubble { max-width: 80%; }',
    '#local-reader .lr-composer { flex: none; padding: 8px 12px calc(10px + env(safe-area-inset-bottom, 0px)); max-width: 784px; width: 100%; margin: 0 auto; box-sizing: border-box; }',
    '#local-reader .lr-waiting { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; padding: 10px 12px; border-radius: 14px;',
    '  background: var(--lr-card); border: 1px solid var(--lr-accent); font-size: 14px; }',
    '#local-reader .lr-waiting[hidden] { display: none; }',
    '#local-reader .lr-waiting-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }',
    '#local-reader .lr-waiting-go { flex: none; border: 0; border-radius: 999px; padding: 7px 12px; background: var(--lr-accent); color: var(--lr-accent-fg); font-size: 14px; }',
    '#local-reader .lr-waiting-go.lr-quiet { background: transparent; color: var(--lr-muted); border: 1px solid var(--lr-line); padding: 5px 12px; font-size: 13px; }',
    '#local-reader .lr-waiting.lr-prompt { flex-direction: column; align-items: stretch; gap: 8px; max-height: 60vh; overflow-y: auto; }',
    '#local-reader .lr-prompt-question { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.45; }',
    '#local-reader .lr-options { display: flex; flex-direction: column; gap: 6px; }',
    '#local-reader .lr-option { display: flex; align-items: flex-start; gap: 10px; text-align: left; padding: 9px 12px; border-radius: 10px; cursor: pointer;',
    '  border: 1px solid var(--lr-line); background: transparent; color: var(--lr-fg); font: inherit; font-size: 14px; }',
    '#local-reader .lr-option:hover { border-color: var(--lr-accent); }',
    '#local-reader .lr-option.lr-current { border-color: var(--lr-accent); }',
    '#local-reader .lr-option-n { flex: none; min-width: 1.2em; color: var(--lr-muted); font-variant-numeric: tabular-nums; }',
    '#local-reader .lr-option-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; overflow-wrap: anywhere; }',
    '#local-reader .lr-option-detail { color: var(--lr-muted); font-size: 13px; }',
    '#local-reader .lr-prompt-foot { display: flex; align-items: center; gap: 8px; }',
    '#local-reader .lr-prompt-hint { flex: 1; min-width: 0; color: var(--lr-muted); font-size: 12px; }',
    '#local-reader .lr-box { background: var(--lr-card); border: 1px solid var(--lr-line); border-radius: 22px; padding: 10px 10px 8px 14px;',
    '  box-shadow: 0 1px 6px rgb(0 0 0 / .05); }',
    '#local-reader .lr-input { display: block; width: 100%; box-sizing: border-box; border: 0; outline: 0; resize: none; background: transparent; color: var(--lr-fg);',
    '  font: 16px/1.5 inherit; font-family: inherit; padding: 2px 0; max-height: 35vh; }',
    '#local-reader .lr-input::placeholder { color: var(--lr-muted); }',
    '#local-reader .lr-actions { display: flex; align-items: center; gap: 8px; margin-top: 6px; }',
    '#local-reader .lr-space { flex: 1; }',
    '#local-reader .lr-uploading { font-size: 12px; color: var(--lr-muted); font-variant-numeric: tabular-nums; }',
    '#local-reader .lr-round { width: 34px; height: 34px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; padding: 0; }',
    '#local-reader .lr-attach { border: 1px solid var(--lr-line); background: transparent; color: var(--lr-fg); margin-left: -4px; }',
    '#local-reader .lr-send { border: 0; background: var(--lr-accent); color: var(--lr-accent-fg); }',
    '#local-reader .lr-send:disabled { opacity: .35; }',
    '#local-reader .lr-send[data-mode="stop"] { background: var(--lr-fg); color: var(--lr-bg); }',
    '@keyframes lr-spin { to { transform: rotate(360deg); } }',
    '@keyframes lr-pulse { 50% { opacity: .35; } }',
    '#local-reader .lr-run { display: inline-flex; align-items: center; gap: 3px; margin-left: 6px; vertical-align: 1px; padding: 1px 8px; border-radius: 999px;',
    '  border: 1px solid var(--lr-line); background: var(--lr-card); color: var(--lr-fg); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; }',
    '#local-reader .lr-run:hover { border-color: var(--lr-accent); color: var(--lr-accent); }',
    '#local-reader .lr-code-bar .lr-run { margin: 0 6px 0 auto; }',
    '#local-reader .lr-code-bar .lr-run + .lr-code-copy { margin-left: 0; }',
    // 选项菜单：电脑上是输入框上方的卡片；手机上是从底部弹出的面板，背后压暗，选项是整行的大按钮
    '#local-reader .lr-prompt-handle, #local-reader .lr-prompt-mini, #local-reader .lr-prompt-shade, #local-reader .lr-prompt-later { display: none; }',
    '#local-reader:not(.lr-desk).lr-asking .lr-prompt-shade { display: block; position: absolute; inset: 0; z-index: 4; background: rgb(0 0 0 / .42);',
    '  animation: lr-fade .2s ease; }',
    '#local-reader:not(.lr-desk) .lr-waiting.lr-prompt:not(.lr-min) { position: absolute; left: 0; right: 0; bottom: 0; z-index: 5; margin: 0;',
    '  max-height: 82%; gap: 10px; padding: 0 16px calc(14px + env(safe-area-inset-bottom, 0px)); border: 0; border-radius: 20px 20px 0 0;',
    '  background: var(--lr-bg); box-shadow: 0 -12px 40px rgb(0 0 0 / .3); animation: lr-sheet-up .24s cubic-bezier(.2,.8,.2,1); }',
    '#local-reader:not(.lr-desk) .lr-prompt:not(.lr-min) .lr-prompt-handle { display: flex; justify-content: center; position: sticky; top: 0; z-index: 1;',
    '  margin: 0 -16px; padding: 9px 0 8px; background: var(--lr-bg); touch-action: none; }',
    '#local-reader .lr-prompt-handle span { width: 38px; height: 5px; border-radius: 3px; background: var(--lr-line); }',
    '#local-reader:not(.lr-desk) .lr-prompt:not(.lr-min) .lr-prompt-question { font-size: 16px; line-height: 1.5; padding: 0 2px; }',
    '#local-reader:not(.lr-desk) .lr-prompt:not(.lr-min) .lr-options { gap: 8px; }',
    '#local-reader:not(.lr-desk) .lr-prompt:not(.lr-min) .lr-option { min-height: 54px; padding: 12px 16px; border-radius: 14px; font-size: 16px;',
    '  background: var(--lr-card); border-color: transparent; }',
    '#local-reader:not(.lr-desk) .lr-prompt:not(.lr-min) .lr-option.lr-current { border-color: var(--lr-accent); }',
    '#local-reader:not(.lr-desk) .lr-prompt:not(.lr-min) .lr-option:active { background: var(--lr-line); }',
    '#local-reader:not(.lr-desk) .lr-prompt:not(.lr-min) .lr-option-n { font-size: 14px; }',
    '#local-reader:not(.lr-desk) .lr-prompt:not(.lr-min) .lr-option-detail { font-size: 13.5px; }',
    '#local-reader:not(.lr-desk) .lr-prompt:not(.lr-min) .lr-prompt-foot { flex-wrap: wrap; padding-top: 2px; }',
    '#local-reader:not(.lr-desk) .lr-prompt:not(.lr-min) .lr-prompt-hint { flex-basis: 100%; }',
    '#local-reader:not(.lr-desk) .lr-prompt:not(.lr-min) .lr-prompt-later { display: inline-block; margin-right: auto; }',
    // 收起：输入框上方一条，点它弹回去
    '#local-reader .lr-waiting.lr-min { padding: 0; border-color: var(--lr-accent); }',
    '#local-reader .lr-waiting.lr-min > :not(.lr-prompt-mini) { display: none; }',
    '#local-reader .lr-waiting.lr-min .lr-prompt-mini { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 48px; padding: 0 14px;',
    '  border: 0; background: none; color: var(--lr-fg); font: inherit; font-size: 15px; text-align: left; cursor: pointer; }',
    '#local-reader .lr-prompt-mini-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: #f59e0b; animation: lr-pulse 1.6s ease-in-out infinite; }',
    '#local-reader .lr-prompt-mini-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '#local-reader .lr-prompt-mini-go { flex: none; color: var(--lr-accent); font-weight: 600; }',
    '@keyframes lr-sheet-up { from { transform: translateY(100%); } to { transform: none; } }',
    '@keyframes lr-fade { from { opacity: 0; } to { opacity: 1; } }',
    // 手机（触屏）：能点的东西都至少 40px 高，手指不会点偏
    '#local-reader:not(.lr-desk) .lr-tool summary { min-height: 40px; }',
    '#local-reader:not(.lr-desk) .lr-round { width: 40px; height: 40px; }',
    '#local-reader:not(.lr-desk) .lr-option { min-height: 48px; align-items: center; padding: 11px 14px; font-size: 15px; }',
    '#local-reader:not(.lr-desk) .lr-waiting-go { padding: 10px 16px; font-size: 15px; }',
    '#local-reader:not(.lr-desk) .lr-run { padding: 4px 12px; font-size: 13px; }',
    '#local-reader:not(.lr-desk) .lr-hint-btn { padding: 7px 14px; font-size: 13px; }',
    '#local-reader:not(.lr-desk) .lr-tasks-bar { padding: 10px 14px; font-size: 14px; }',
    '#local-reader:not(.lr-desk) .lr-jump { width: 42px; height: 42px; }',
    '#local-reader:not(.lr-desk) .lr-more { min-height: 40px; }',
  ].join('\n')
    // 右边侧栏（side.js）里的子智能体对话也用这里的样式：.lr-scope 当作阅读视图
    .replace(/#local-reader (?=[.\[:a-z])/g, ':is(#local-reader, .lr-scope) ')
    + '\n.lr-scope { --lr-bg: #faf9f5; --lr-fg: #141413; --lr-muted: #73726c; --lr-line: #e8e6dc; --lr-bubble: #f0eee6;'
    + ' --lr-card: #ffffff; --lr-code: #f5f4ef; --lr-accent: #d97757; --lr-accent-fg: #ffffff; --lr-link: #2f6fb5; --lr-danger: #b4432b; }'
    + '\n.lr-scope.lr-dark { --lr-bg: #262624; --lr-fg: #f5f4ee; --lr-muted: #a6a39a; --lr-line: #3a3936; --lr-bubble: #141413;'
    + ' --lr-card: #30302e; --lr-code: #2c2b28; --lr-link: #7fb0e8; --lr-danger: #e0826b; }';
  document.head.appendChild(style);

  // 给 side.js：侧栏里画子智能体的对话、图标
  // 搜索结果跳过来：等这个会话的内容读到，滚到那个时间的那一条，闪一下。对话很长、没读到那么早时放弃（搜索窗口里能看前后文）。
  function reveal(target, at, done) {
    var until = Date.now() + 12000;
    (function look() {
      if (Date.now() > until) { done(false); return; }
      var here = target.key ? view.key === target.key && ui.pageTabKey() === target.key : target.sessionId && L.currentSessionId() === target.sessionId;
      var ready = view.shown && view.order.length && here;
      if (!ready) { setTimeout(look, 200); return; }
      var id = view.order.find(function (item) { var one = view.items.get(item); return one && one.at && Math.abs(one.at - at) < 1000; });
      if (id === undefined) { done(false); return; }
      view.follow = false;
      view.limit = Math.max(view.limit, view.order.length - view.order.indexOf(id) + 20);
      view.firstId = null;
      render();
      requestAnimationFrame(function () {
        var entry = nodes.get(id);
        if (!entry || !entry.node.isConnected) { done(false); return; }
        for (var up = entry.node.parentElement; up && up !== parts.list; up = up.parentElement) { if (up.tagName === 'DETAILS') { up.open = true; } }
        entry.node.scrollIntoView({ block: 'center' });
        lastScrollTop = parts.scroll.scrollTop;
        entry.node.classList.add('lr-flash');
        setTimeout(function () { entry.node.classList.remove('lr-flash'); }, 2400);
        done(true);
      });
    })();
  }

  L.reader = { canSend: canSend, canSendNow: canSendNow, sendNow: sendNow, status: statusNow, interrupted: interrupted, asking: asking, send: sendText, ready: whenLibs, reveal: reveal, addRef: addRef, shown: function () { return Boolean(view.shown); }, renderItem: renderItem, splitFiles: splitAttachments, thumb: attachmentThumb, svg: svg, linkPaths: linkPaths, onPathClick: onListClick };
  sync();
})();
