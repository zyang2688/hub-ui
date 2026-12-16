// 由 launcher.mjs 注入（defer），在 side.js 之后执行。
// 全局搜索（⌘K）：所有对话（包括子智能体、工具的输入输出）和记忆。左边是结果，按会话归在一起；右边是那一条的前后文，
// 直接从索引里读，不用先打开那个会话。手机上占满屏幕，点结果进前后文。索引和查询见 search-worker.mjs。
(function () {
  'use strict';

  var L = window.__cloudcliLocal;
  if (!L || !L.ui || !L.reader) { return; }
  var ui = L.ui;
  var el = ui.el;
  var icon = ui.icon;
  var R = L.reader;

  var RECENT = 'local-search-recent';
  var MAC = /Mac|iP(hone|ad)/.test(navigator.platform);
  var SCOPES = [['all', '全部'], ['chat', '对话'], ['memory', '记忆'], ['tools', '命令和工具']];
  var KIND = { user: '你', assistant: 'Claude', summary: '压缩摘要', event: '通知', tool: '工具', result: '输出', memory: '记忆' };
  var box = null; // 打开着的窗口
  var state = { scope: 'all', project: false, query: '', rows: [], at: -1, seq: 0, data: null };
  var dark = function () { return document.documentElement.classList.contains('dark'); };

  function recent() { try { return JSON.parse(localStorage.getItem(RECENT) || '[]').filter(function (item) { return typeof item === 'string'; }); } catch (e) { return []; } }
  function remember(query) {
    query = query.trim();
    if (query.length < 2) { return; }
    var list = [query].concat(recent().filter(function (item) { return item !== query; })).slice(0, 8);
    try { localStorage.setItem(RECENT, JSON.stringify(list)); } catch (e) { /* 无痕模式 */ }
  }

  function when(at) {
    if (!at) { return ''; }
    var date = new Date(at);
    var now = new Date();
    var two = function (value) { return String(value).padStart(2, '0'); };
    var clock = two(date.getHours()) + ':' + two(date.getMinutes());
    if (date.toDateString() === now.toDateString()) { return clock; }
    return (date.getFullYear() === now.getFullYear() ? '' : date.getFullYear() + ' 年 ') + (date.getMonth() + 1) + ' 月 ' + date.getDate() + ' 日 ' + clock;
  }
  function folder(cwd) { return cwd ? cwd.split('/').filter(Boolean).pop() || cwd : ''; }

  // 命中的字标出来：切成文字和 <mark>，不拼 HTML
  function marked(text, terms) {
    var nodes = [];
    var lower = text.toLowerCase();
    var at = 0;
    while (at < text.length) {
      var next = -1;
      var length = 0;
      terms.forEach(function (term) { var found = lower.indexOf(term, at); if (found >= 0 && (next < 0 || found < next || (found === next && term.length > length))) { next = found; length = term.length; } });
      if (next < 0) { break; }
      if (next > at) { nodes.push(document.createTextNode(text.slice(at, next))); }
      nodes.push(el('mark', { text: text.slice(next, next + length) }));
      at = next + length;
    }
    nodes.push(document.createTextNode(text.slice(at)));
    return nodes;
  }

  // 前后文里是渲染好的 Markdown，用浏览器的高亮接口标，不动内容
  function highlight(root, terms) {
    if (!window.CSS || !CSS.highlights || !window.Highlight) { return; }
    var ranges = [];
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode() && ranges.length < 2000) {
      var lower = walker.currentNode.data.toLowerCase();
      terms.forEach(function (term) {
        for (var at = lower.indexOf(term); at >= 0 && ranges.length < 2000; at = lower.indexOf(term, at + term.length)) {
          var range = new Range();
          range.setStart(walker.currentNode, at);
          range.setEnd(walker.currentNode, Math.min(walker.currentNode.data.length, at + term.length));
          ranges.push(range);
        }
      });
    }
    CSS.highlights.set('local-search', new Highlight(...ranges));
  }

  // ---------- 窗口 ----------
  function open(query) {
    if (box) {
      if (typeof query === 'string') { box.input.value = query; changed(); }
      box.input.focus();
      return;
    }
    var before = document.activeElement;
    var input = el('input', {
      type: 'text', class: 'lq-input', placeholder: '搜索所有对话和记忆', 'aria-label': '搜索所有对话和记忆', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'search',
    });
    var project = ui.homeOpen() ? null : ui.currentProject();
    if (!project) { state.project = false; }
    box = {
      input: input, before: before, project: project,
      status: el('span', { class: 'lq-status' }),
      filters: el('div', { class: 'lq-filters' }),
      list: el('div', { class: 'lq-list', role: 'listbox', 'aria-label': '搜索结果' }),
      view: el('div', { class: 'lq-view' }),
    };
    box.panel = el('div', { class: 'lq-panel lr-scope' + (dark() ? ' lr-dark' : ''), role: 'dialog', 'aria-label': '搜索' }, [
      el('div', { class: 'lq-head' }, [icon('search', 'lq-glass'), input, box.status, el('button', { type: 'button', class: 'lq-x', 'aria-label': '关闭', onclick: close }, [icon('close')])]),
      box.filters,
      el('div', { class: 'lq-body' }, [box.list, box.view]),
    ]);
    box.backdrop = el('div', { class: 'lq-backdrop', onpointerdown: function (event) { if (event.target === box.backdrop) { close(); } } }, [box.panel]);
    document.body.appendChild(box.backdrop);
    document.addEventListener('keydown', onKey, true);
    input.addEventListener('input', changed);
    input.value = typeof query === 'string' ? query : state.query;
    if (typeof query !== 'string') { input.select(); }
    renderFilters();
    changed();
    input.focus();
    R.ready(function () { if (box && state.rows[state.at]) { preview(state.rows[state.at]); } }); // Markdown 的库第一次用时才加载
  }

  function close() {
    if (!box) { return; }
    remember(box.input.value);
    var before = box.before;
    document.removeEventListener('keydown', onKey, true);
    clearTimeout(box.timer);
    clearTimeout(box.viewTimer);
    box.backdrop.remove();
    box = null;
    state.seq += 1;
    if (window.CSS && CSS.highlights) { CSS.highlights.delete('local-search'); }
    if (before && before.isConnected && before.focus) { before.focus(); }
  }

  function onKey(event) {
    if (!box) { return; }
    if (event.isComposing || event.keyCode === 229) { return; } // 输入法正在选字
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (box.panel.classList.contains('lq-reading')) { box.panel.classList.remove('lq-reading'); } else { close(); }
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!state.rows.length) { return; }
      event.preventDefault();
      event.stopPropagation();
      select(Math.max(0, Math.min(state.rows.length - 1, state.at + (event.key === 'ArrowDown' ? 1 : -1))), true);
    }
    if (event.key === 'Enter' && document.activeElement === box.input) {
      event.preventDefault();
      event.stopPropagation();
      var row = state.rows[state.at];
      if (row) { go(row); }
    }
  }

  function renderFilters() {
    box.filters.replaceChildren.apply(box.filters, SCOPES.map(function (item) {
      return el('button', { type: 'button', class: 'lq-chip' + (state.scope === item[0] ? ' active' : ''), 'aria-pressed': String(state.scope === item[0]), text: item[1],
        onclick: function () { state.scope = item[0]; renderFilters(); ask(); box.input.focus(); } });
    }).concat(box.project ? [
      el('span', { class: 'lq-space' }),
      el('button', { type: 'button', class: 'lq-chip' + (state.project ? ' active' : ''), 'aria-pressed': String(state.project), title: box.project.fullPath, text: '只看 ' + (box.project.displayName || folder(box.project.fullPath)),
        onclick: function () { state.project = !state.project; renderFilters(); ask(); box.input.focus(); } }),
    ] : []));
  }

  function changed() {
    state.query = box.input.value;
    clearTimeout(box.timer);
    box.timer = setTimeout(ask, state.query.trim() ? 70 : 0);
  }

  function ask() {
    if (!box) { return; }
    clearTimeout(box.timer);
    var query = state.query.trim();
    var seq = state.seq += 1;
    if (!query) { state.data = null; renderList(); status(null); return; }
    var url = '/__local/search?q=' + encodeURIComponent(query) + '&scope=' + state.scope + (state.project && box.project ? '&project=' + encodeURIComponent(box.project.fullPath) : '');
    ui.api(url).then(function (result) {
      if (seq !== state.seq || !box) { return; } // 又打了字
      state.data = result.ok && result.body ? result.body : { error: ui.errorText(result, '搜索失败'), groups: [], titles: [], terms: [] };
      renderList();
      status(result.body && result.body.index);
    });
  }

  function status(index) {
    var text = '';
    if (index && (index.state === 'building' || index.state === 'starting')) {
      text = '正在建索引' + (index.total ? ' ' + Math.floor(index.done / index.total * 100) + '%' : '') + '，结果还不全';
      var seq = state.seq;
      setTimeout(function () { if (box && seq === state.seq) { ask(); } }, 2500);
    } else if (state.data && !state.data.error && state.query.trim()) {
      text = state.data.total ? state.data.total + (state.data.more ? '+' : '') + ' 条 · ' + state.data.ms + ' ms' : '';
    }
    box.status.textContent = text;
  }

  // ---------- 结果 ----------
  function renderList() {
    state.rows = [];
    state.at = -1;
    var data = state.data;
    var nodes = [];
    if (!data) {
      var list = recent();
      if (list.length) {
        nodes.push(el('div', { class: 'lq-section', text: '最近搜过' }));
        list.forEach(function (query) {
          nodes.push(el('button', { type: 'button', class: 'lq-recent', onclick: function () { box.input.value = query; changed(); box.input.focus(); } }, [icon('history'), el('span', { text: query })]));
        });
      } else {
        nodes.push(el('div', { class: 'lq-empty', text: '搜所有对话、命令输出和记忆。几个词用空格隔开，要连在一起就加引号。' }));
      }
      box.list.replaceChildren.apply(box.list, nodes);
      box.view.replaceChildren();
      return;
    }
    function row(target, node) {
      var index = state.rows.length;
      target.node = node;
      state.rows.push(target);
      node.classList.add('lq-row');
      node.setAttribute('role', 'option');
      node.addEventListener('click', function () { select(index, false); box.panel.classList.add('lq-reading'); });
      node.addEventListener('dblclick', function () { go(target); });
      return node;
    }
    if (data.titles.length) {
      nodes.push(el('div', { class: 'lq-section', text: '标题' }));
      data.titles.forEach(function (item) {
        nodes.push(row({ session: item.session, title: item.title, cwd: item.cwd, titleOnly: true, at: item.at }, el('div', { class: 'lq-title-row' }, [
          icon('chat'), el('span', { class: 'lq-name' }, marked(item.title, data.terms)), el('span', { class: 'lq-meta', text: [folder(item.cwd), when(item.at)].filter(Boolean).join(' · ') }),
        ])));
      });
    }
    if (data.groups.length && data.titles.length) { nodes.push(el('div', { class: 'lq-section', text: '内容' })); }
    data.groups.forEach(function (group) {
      var memory = group.type === 'memory';
      nodes.push(el('div', { class: 'lq-group' }, [
        icon(memory ? 'file' : 'chat'),
        el('span', { class: 'lq-name', text: group.title || (memory ? folder(group.path) : '没有标题的对话') }),
        el('span', { class: 'lq-meta', text: [memory ? '记忆' : folder(group.cwd), when(group.at)].filter(Boolean).join(' · ') }),
      ]));
      group.hits.forEach(function (hit) {
        nodes.push(row({ id: hit.id, session: group.session, path: group.path, title: group.title, cwd: group.cwd, at: hit.at, agent: hit.agent, kind: hit.kind }, el('div', { class: 'lq-hit' }, [
          el('span', { class: 'lq-kind lq-' + hit.kind, text: (hit.agent ? '子智能体 · ' : '') + (hit.label || KIND[hit.kind] || '') }),
          el('span', { class: 'lq-text' }, marked(hit.text, data.terms)),
        ])));
      });
      if (group.count > group.hits.length) { nodes.push(el('div', { class: 'lq-rest', text: '这里还有 ' + (group.count - group.hits.length) + (data.more ? '+' : '') + ' 条' })); }
    });
    if (!state.rows.length) { nodes.push(el('div', { class: 'lq-empty', text: data.error || '没有找到。换个说法，或者少写几个词试试。' })); }
    box.list.replaceChildren.apply(box.list, nodes);
    box.list.scrollTop = 0;
    if (state.rows.length) { select(0, false); } else { box.view.replaceChildren(); }
  }

  function select(index, scroll) {
    var old = state.rows[state.at];
    if (old) { old.node.classList.remove('active'); old.node.removeAttribute('aria-selected'); }
    state.at = index;
    var row = state.rows[index];
    row.node.classList.add('active');
    row.node.setAttribute('aria-selected', 'true');
    if (scroll) { row.node.scrollIntoView({ block: 'nearest' }); }
    clearTimeout(box.viewTimer);
    box.viewTimer = setTimeout(function () { preview(row); }, scroll ? 90 : 0); // 按住方向键时不每条都读
  }

  // ---------- 前后文 ----------
  function running(row) {
    return row.session ? ui.openTabs().find(function (tab) { return tab.claudeSessionId === row.session || tab.sessionId === row.session; }) : null;
  }

  function go(row) {
    if (row.path) {
      close();
      if (!L.openPathText) { return; }
      L.openPathText(row.path, window.innerWidth / 2, 120).then(function (found) { if (!found) { ui.toast('先打开一个项目，才能打开这个文件'); } });
      return;
    }
    close();
    ui.goToSession(row.session, { title: row.title }).then(function (target) {
      if (!target || row.titleOnly || row.agent || !row.at) { return; }
      R.reveal(target, row.at, function (found) { if (!found && R.shown()) { ui.toast('这一条在很早以前，对话里没有读到那里。搜索窗口里能看它的前后文'); } });
    });
  }

  function refer(row) {
    var tab = running(row);
    close();
    R.addRef({ id: row.session, key: tab ? tab.key : null, name: (tab && tab.agentName) || '', title: row.title || '没有标题的对话', live: Boolean(tab && tab.agentName) });
  }

  function viewHead(row) {
    var tab = running(row);
    var inChat = !ui.homeOpen() && ui.currentTab() && R.shown();
    return el('div', { class: 'lq-view-head' }, [
      el('button', { type: 'button', class: 'lq-back', 'aria-label': '返回结果', onclick: function () { box.panel.classList.remove('lq-reading'); } }, [icon('back')]),
      el('div', { class: 'lq-view-title' }, [
        el('div', { class: 'lq-name', text: row.title || (row.path ? folder(row.path) : '没有标题的对话'), title: row.path || row.cwd || '' }),
        el('div', { class: 'lq-meta', text: row.path ? row.path.replace(/^\/Users\/[^/]+/, '~') : [folder(row.cwd), row.agent ? '子智能体' : '', tab ? '开着' : ''].filter(Boolean).join(' · ') }),
      ]),
      row.session && inChat && !(tab && tab.key === ui.currentTab().key) ? el('button', { type: 'button', class: 'lq-btn', title: '放进输入框，让 Claude 去看或者和它对话', text: '引用', onclick: function () { refer(row); } }) : null,
      el('button', { type: 'button', class: 'lq-btn primary', text: row.path ? '打开文件' : tab ? '切过去' : '恢复会话', title: row.path || tab ? null : '在标签里接着这个会话', onclick: function () { go(row); } }),
    ]);
  }

  function itemNode(item, hit) {
    var node;
    if (item.kind === 'user') {
      node = R.renderItem({ kind: 'user', text: item.text, at: item.at });
    } else if (item.kind === 'assistant' || item.kind === 'memory') {
      node = R.renderItem({ kind: 'text', text: item.kind === 'memory' ? item.text.replace(/^---\n([\s\S]*?)\n---\n/, '```yaml\n$1\n```\n') : item.text, at: item.at });
    } else {
      var first = item.text.split('\n').find(function (line) { return line.trim(); }) || '';
      node = el('details', { class: 'lr-tool lq-tool' }, [
        el('summary', {}, [el('span', { class: 'lr-tool-label', text: item.label || KIND[item.kind] }), el('span', { class: 'lr-tool-summary', text: first.slice(0, 160) })]),
        el('div', { class: 'lr-tool-body' }, [el('pre', { class: 'lr-pre', text: item.text })]),
      ]);
      node.open = hit;
    }
    node.classList.add('lq-item');
    if (hit) { node.classList.add('lq-hit-item'); }
    return node;
  }

  function preview(row) {
    if (!box) { return; }
    var seq = box.viewSeq = (box.viewSeq || 0) + 1;
    if (row.titleOnly) {
      box.view.replaceChildren(viewHead(row), el('div', { class: 'lq-empty', text: '标题对上了。搜更具体的词可以看到里面的内容。' }));
      return;
    }
    ui.api('/__local/search/around?id=' + row.id + '&before=10&after=14').then(function (result) {
      if (!box || seq !== box.viewSeq) { return; }
      if (!result.ok || !result.body) { box.view.replaceChildren(viewHead(row), el('div', { class: 'lq-empty', text: ui.errorText(result, '读不到前后文') })); return; }
      var data = result.body;
      var terms = (state.data && state.data.terms) || [];
      var flow = el('div', { class: 'lq-flow' });
      var scroll = el('div', { class: 'lq-scroll' });
      var earlier = el('button', { type: 'button', class: 'lq-more', text: '更早的', hidden: !data.hasBefore, onclick: function () { extend(true); } });
      var later = el('button', { type: 'button', class: 'lq-more', text: '更晚的', hidden: !data.hasAfter, onclick: function () { extend(false); } });
      var first = data.items[0].id;
      var last = data.items[data.items.length - 1].id;
      var hit = null;
      data.items.forEach(function (item) {
        var node = itemNode(item, item.id === row.id);
        if (item.id === row.id) { hit = node; }
        flow.appendChild(node);
      });
      scroll.append(earlier, flow, later);
      box.view.replaceChildren(viewHead(row), scroll);
      highlight(flow, terms);
      // 命中的那个词滚到中间：一条可能很长，光滚到这一条的开头看不到
      var mark = firstMatch(hit, terms);
      var inner = mark && mark.startContainer.parentElement.closest('.lr-pre'); // 输出自己也能滚，先在里面滚到
      if (inner) { inner.scrollTop += mark.getBoundingClientRect().top - inner.getBoundingClientRect().top - inner.clientHeight / 3; }
      var target = mark ? mark.getBoundingClientRect() : hit.getBoundingClientRect();
      scroll.scrollTop += target.top - scroll.getBoundingClientRect().top - Math.min(scroll.clientHeight * 0.35, 220);

      function extend(up) {
        ui.api('/__local/search/around?id=' + (up ? first : last) + (up ? '&before=30' : '&after=30')).then(function (more) {
          if (!box || seq !== box.viewSeq || !more.ok) { return; }
          var items = more.body.items.filter(function (item) { return up ? item.id < first : item.id > last; });
          if (items.length) {
            var height = scroll.scrollHeight;
            var nodes = items.map(function (item) { return itemNode(item, false); });
            if (up) { flow.prepend.apply(flow, nodes); first = items[0].id; scroll.scrollTop += scroll.scrollHeight - height; } else { flow.append.apply(flow, nodes); last = items[items.length - 1].id; }
          }
          if (up) { earlier.hidden = !more.body.hasBefore; } else { later.hidden = !more.body.hasAfter; }
          highlight(flow, terms);
        });
      }
    });
  }

  function firstMatch(root, terms) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      var lower = walker.currentNode.data.toLowerCase();
      var found = terms.map(function (term) { return lower.indexOf(term); }).filter(function (at) { return at >= 0; });
      if (found.length) {
        var range = new Range();
        range.setStart(walker.currentNode, Math.min.apply(null, found));
        range.setEnd(walker.currentNode, Math.min.apply(null, found) + 1);
        if (range.getClientRects().length) { return range; }
      }
    }
    return null;
  }

  // ⌘K（Windows、Linux 上 Ctrl+K，在终端里除外，那里是删到行尾）。主程序自己也有一个 ⌘K，这里先接住。
  window.addEventListener('keydown', function (event) {
    if (event.shiftKey || event.altKey || event.key.toLowerCase() !== 'k' || !(MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) { return; }
    if (!document.getElementById('local-tabs') || (!MAC && event.target.closest && event.target.closest('.xterm'))) { return; }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (box) { close(); } else { open(); }
  }, true);

  var style = document.createElement('style');
  style.textContent = [
    '.lq-backdrop { position: fixed; inset: 0; z-index: 90; display: flex; justify-content: center; align-items: flex-start; padding: min(9vh, 84px) 24px 24px; background: rgb(0 0 0 / .34); }',
    '.lq-panel { display: flex; flex-direction: column; width: min(1080px, 100%); height: min(720px, 100%); overflow: hidden; border: 1px solid var(--lr-line); border-radius: 16px; background: var(--lr-bg); color: var(--lr-fg); box-shadow: 0 24px 80px rgb(0 0 0 / .36); font-size: 14px; }',
    '.lq-head { flex: none; display: flex; align-items: center; gap: 10px; padding: 12px 12px 10px 18px; }',
    '.lq-glass { flex: none; color: var(--lr-muted); }',
    '.lq-panel .l-icon { display: inline-flex; width: 17px; height: 17px; } .lq-panel .l-icon svg { width: 100%; height: 100%; }',
    '.lq-input { flex: 1; min-width: 0; height: 34px; border: 0; outline: 0; background: transparent; color: inherit; font: inherit; font-size: 17px; }',
    '.lq-input::placeholder { color: var(--lr-muted); }',
    '.lq-status { flex: none; color: var(--lr-muted); font-size: 12px; font-variant-numeric: tabular-nums; }',
    '.lq-x { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; border: 0; border-radius: 8px; background: transparent; color: var(--lr-muted); cursor: pointer; }',
    '.lq-x:hover { background: var(--lr-code); color: var(--lr-fg); }',
    '.lq-filters { flex: none; display: flex; align-items: center; gap: 6px; padding: 0 14px 10px; border-bottom: 1px solid var(--lr-line); overflow-x: auto; scrollbar-width: none; }',
    '.lq-chip { flex: none; height: 28px; padding: 0 12px; border: 1px solid var(--lr-line); border-radius: 999px; background: transparent; color: var(--lr-muted); font: inherit; font-size: 12.5px; cursor: pointer; max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '.lq-chip:hover { color: var(--lr-fg); }',
    '.lq-chip.active { border-color: transparent; background: color-mix(in srgb, #d97757 18%, transparent); color: var(--lr-fg); }',
    '.lq-space { flex: 1; }',
    '.lq-body { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(300px, 42%) 1fr; }',
    '.lq-list { min-height: 0; overflow-y: auto; padding: 6px 8px 16px; border-right: 1px solid var(--lr-line); overscroll-behavior: contain; }',
    '.lq-section { padding: 10px 10px 4px; color: var(--lr-muted); font-size: 12px; }',
    '.lq-group, .lq-title-row { display: flex; align-items: center; gap: 8px; padding: 12px 10px 5px; }',
    '.lq-title-row { padding: 8px 10px; }',
    '.lq-group .l-icon, .lq-title-row .l-icon { flex: none; width: 15px; height: 15px; color: var(--lr-muted); }',
    '.lq-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; font-size: 13.5px; }',
    '.lq-group .lq-name, .lq-title-row .lq-name { flex: 1; }',
    '.lq-meta { flex: none; max-width: 55%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--lr-muted); font-size: 12px; }',
    '.lq-row { border-radius: 9px; cursor: pointer; }',
    '.lq-row:hover { background: color-mix(in srgb, var(--lr-fg) 5%, transparent); }',
    '.lq-row.active { background: color-mix(in srgb, #d97757 15%, transparent); }',
    '.lq-hit { display: flex; gap: 8px; align-items: baseline; padding: 6px 10px; }',
    '.lq-kind { flex: none; width: 58px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--lr-muted); font-size: 12px; text-align: right; }',
    '.lq-text { flex: 1; min-width: 0; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; line-height: 1.5; overflow-wrap: anywhere; font-size: 13px; }',
    '.lq-panel mark { padding: 0 1px; border-radius: 3px; background: color-mix(in srgb, #f0b64b 45%, transparent); color: inherit; }',
    '::highlight(local-search) { background-color: rgb(240 182 75 / .45); }',
    '.lq-rest { padding: 2px 10px 4px 76px; color: var(--lr-muted); font-size: 12px; }',
    '.lq-recent { display: flex; align-items: center; gap: 10px; width: 100%; padding: 9px 10px; border: 0; border-radius: 9px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }',
    '.lq-recent:hover { background: color-mix(in srgb, var(--lr-fg) 5%, transparent); } .lq-recent .l-icon { width: 15px; height: 15px; color: var(--lr-muted); }',
    '.lq-empty { padding: 28px 18px; color: var(--lr-muted); line-height: 1.7; text-align: center; }',
    '.lq-view { min-width: 0; min-height: 0; display: flex; flex-direction: column; }',
    '.lq-view-head { flex: none; display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-bottom: 1px solid var(--lr-line); }',
    '.lq-view-title { flex: 1; min-width: 0; } .lq-view-title .lq-meta { max-width: none; }',
    '.lq-back { display: none; }',
    '.lq-btn { flex: none; height: 30px; padding: 0 12px; border: 1px solid var(--lr-line); border-radius: 8px; background: transparent; color: inherit; font: inherit; font-size: 13px; cursor: pointer; }',
    '.lq-btn:hover { background: var(--lr-code); } .lq-btn.primary { border-color: transparent; background: #d97757; color: #fff; } .lq-btn.primary:hover { background: #c9694b; }',
    '.lq-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 14px 18px 24px; overscroll-behavior: contain; }',
    '.lq-flow { display: flex; flex-direction: column; gap: 12px; }',
    '.lq-flow .lq-item { min-width: 0; margin-top: 0; } .lq-flow .lq-tool + .lq-tool { margin-top: -10px; } .lq-flow .lq-tool:not([open]) { opacity: .85; } .lq-tool .lr-tool-summary { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '.lq-hit-item { border-radius: 10px; box-shadow: -10px 0 0 -7px #d97757; }',
    '.lq-more { display: block; margin: 8px auto; padding: 5px 14px; border: 1px solid var(--lr-line); border-radius: 999px; background: transparent; color: var(--lr-muted); font: inherit; font-size: 12.5px; cursor: pointer; } .lq-more[hidden] { display: none; }',
    '@media (max-width: 767px) {',
    '  .lq-backdrop { padding: 0; bottom: var(--keyboard-height, 0px); } .lq-panel { width: 100%; height: 100%; border: 0; border-radius: 0; padding-top: env(safe-area-inset-top, 0px); }',
    '  .lq-head { padding: 8px 8px 8px 14px; } .lq-x { width: 42px; height: 42px; } .lq-chip { height: 34px; font-size: 13.5px; }',
    '  .lq-body { display: block; position: relative; } .lq-list { height: 100%; border-right: 0; } .lq-hit { padding: 10px; } .lq-text { font-size: 14px; }',
    '  .lq-view { position: absolute; inset: 0; background: var(--lr-bg); transform: translateX(100%); visibility: hidden; transition: transform .2s ease, visibility 0s .2s; }',
    '  .lq-reading .lq-view { transform: none; visibility: visible; transition: transform .2s ease; }',
    '  .lq-back { display: inline-flex; align-items: center; justify-content: center; width: 38px; height: 38px; margin-left: -8px; border: 0; background: transparent; color: inherit; } .lq-btn { height: 38px; }',
    '}',
    '@media (prefers-reduced-motion: reduce) { .lq-view { transition: none !important; } }',
  ].join('\n');
  document.head.appendChild(style);

  L.openSearch = open;
})();
