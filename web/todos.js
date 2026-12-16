// 由 launcher.mjs 注入（defer），在 reader.js 之后、side.js 之前执行。
// 右边侧栏的“待办”页：你随时加、拖着排顺序，Claude 按顺序取着做，能合成一批的自己挑（服务器那边见 todos.mjs）。
// 数据跟着任务列表一起轮询（side.js 的 pollTasks）。Claude 在忙时，输入框里按回车也是加到这里；输入框上方另有一份小列表（mini）。
(function () {
  'use strict';

  var L = window.__cloudcliLocal;
  if (!L || !L.ui || !L.reader) { return; }
  var ui = L.ui;
  var el = ui.el;
  var svg = L.reader.svg;

  var data = { auto: true, hook: true, items: [] };
  var ctx = null; // { id, key, session }：现在是哪个会话的
  var cache = {}; // 切回来先显示上次的
  var drafts = {}; // 会话 -> 没加进去的字
  var drawn = '';
  var dragging = false;
  var editing = null; // 正在改的那一件
  var showDone = false;
  var asked = 0;
  var busySeen = false; // 这个会话刚才在忙：停下来时看看要不要接着取（tick）
  var settle = null;
  var MINI_PREF = 'local-todo-mini';
  var miniOpen = localStorage.getItem(MINI_PREF) !== '0';
  var miniWanted = false;
  var mini = el('div', { class: 'ltd-mini', hidden: true });

  var list = el('div', { class: 'ltd-list' });
  var input = el('textarea', { class: 'ltd-input', rows: 1, placeholder: '加一件待办…', 'aria-label': '加一件待办' });
  var addButton = el('button', { type: 'button', class: 'ltd-add', 'aria-label': '加上', title: '加上（回车）', onclick: addTyped }, [svg('plus', 17)]);
  var node = el('div', { class: 'ls2-pane ltd', hidden: true }, [el('div', { class: 'ltd-new' }, [input, addButton]), list]);

  // 和大输入框一样：回车确定，⌘/Win/Ctrl/Shift+回车换行；手机键盘的回车是换行，用按钮确定
  function enterKey(event) {
    if (event.key !== 'Enter' || event.isComposing || event.shiftKey) { return false; }
    if (event.metaKey || event.ctrlKey) { event.preventDefault(); document.execCommand('insertText', false, '\n'); return false; }
    if (matchMedia('(pointer: coarse)').matches) { return false; }
    event.preventDefault();
    return true;
  }

  function grow() { input.style.height = ''; if (input.value && input.scrollHeight) { input.style.height = Math.min(input.scrollHeight, 160) + 'px'; } }

  // 列表里显示的样子：引用的会话只写标题，附件只写文件名（交给 Claude 的还是原文）
  function shown(text) {
    return text.replace(/\s*［引用会话「([^」\n]*)」[^］\n]*］/g, '\n［会话：$1］').replace(/(^|\s)\/(?:\\.|[^\s\\])+\/((?:\\.|[^\s\\/])+\.[A-Za-z0-9]{1,8})(?=\s|$)/g, '$1［$2］').trim();
  }
  // 末尾的附件拿出来显示成小图，剩下的是文字
  function pieces(text) {
    var split = L.reader.splitFiles(text);
    var rest = shown(split.text);
    return { text: rest, files: split.files };
  }
  function thumbs(files, cls) { return files.length ? el('div', { class: cls }, files.map(function (file) { return L.reader.thumb(file); })) : null; }
  input.addEventListener('input', function () { grow(); if (ctx) { drafts[ctx.id] = input.value; } });
  input.addEventListener('keydown', function (event) {
    event.stopPropagation();
    if (enterKey(event)) { addTyped(); }
  });

  function addTyped() {
    var text = input.value.trim();
    if (!text) { input.focus(); return; }
    var id = ctx && ctx.id;
    add(text).then(function (ok) { if (ok && ctx && ctx.id === id) { input.value = ''; delete drafts[id]; grow(); input.focus(); } });
  }

  // 改一下，服务器返回改完的整份
  function act(payload, quiet) {
    var at = ctx;
    if (!at) { return Promise.resolve(null); }
    asked += 1;
    var mine = asked;
    return ui.api('/__local/todos', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign(at.key ? { key: at.key } : { session: at.session }, payload)),
    }).then(function (result) {
      if (!result.ok && quiet) { return null; }
      if (!result.ok) { ui.toast(result.body && result.body.error || '没改成，稍后再试'); drawn = ''; draw(); return null; }
      if (mine === asked) { take(at, result.body.todos); }
      return result.body;
    });
  }

  // 加上一件；Claude 空着就直接开始做。返回 'started'、'asking'（它在等你回答，没开始）、'added' 或 false
  var adding = Promise.resolve();
  function add(text) {
    var mine = adding.then(function () { return act({ action: 'add', text: text }); }); // 连着加几件时一件一件存，顺序不会乱
    adding = mine.catch(function () { /* 下面会报 */ });
    return mine.then(function (body) {
      return body ? startIfIdle().then(function (started) { return started ? 'started' : held() ? 'asking' : 'added'; }) : false;
    });
  }

  // 空着、开着“自动”、没有正在做的：取排在最前面的开始。它正问你问题时不抢，你答完那一轮结束时 Stop 钩子会接着给。
  // 只在你加了一件、点了“做完了”、打开“自动”时才试；你按停止之后，它不会自己又跑起来
  function startIfIdle() {
    if (!data.auto || doing() || !waiting().length || L.reader.asking() || !L.reader.canSend()) { return Promise.resolve(false); }
    return begin({ action: 'take' }, true);
  }

  // Claude 停下来了：有 Stop 钩子的会话多半已经自己接着做了，没有钩子的老会话由网页接着给。
  // 等一秒再看，免得钩子刚要给下一件时这边也发一遍（服务器也只肯给一次）。按停止停下来的不接
  function tick() {
    if (!ctx) { return; }
    if (L.reader.status() === 'busy') { busySeen = true; clearTimeout(settle); settle = null; return; }
    if (!busySeen || settle) { return; }
    var id = ctx.id;
    settle = setTimeout(function () {
      settle = null;
      if (!ctx || ctx.id !== id || !L.reader.canSend()) { return; } // 还忙着、有弹窗：下次再看
      busySeen = false;
      draw();
      if (L.reader.interrupted() || L.reader.asking() || !data.auto) { return; }
      var now = doing();
      if (!now) { startIfIdle(); } else if (!data.hook && !(L.side && L.side.runningTasks())) {
        act({ action: 'done', id: now.id }, true).then(function (body) { if (body) { startIfIdle(); } });
      }
    }, 1200);
  }

  // 不等了，直接发给 Claude（它忙着也能看到）。先从待办里拿掉，没发出去再放回来
  function sendNow(item) {
    if (!L.reader.canSendNow()) { ui.toast('先处理完弹窗或者选择菜单，再发'); return; }
    act({ action: 'remove', id: item.id }).then(function (body) {
      if (!body) { return; }
      if (L.reader.sendNow(item.text)) { return; }
      act({ action: 'add', text: item.text, first: true });
    });
  }

  function held() { return data.auto && !doing() && waiting().length > 0 && L.reader.canSend() && L.reader.asking(); }

  function begin(payload, quiet) {
    return act(payload, quiet).then(function (body) {
      if (!body) { return false; }
      if (L.reader.send(body.prompt)) { return true; }
      ui.toast('没发出去，放回待办了');
      return act({ action: 'reopen', id: body.id }).then(function () { return false; });
    });
  }

  function take(at, value) {
    if (!value || !Array.isArray(value.items)) { return; }
    cache[at.id] = value;
    if (ctx && ctx.id === at.id) { data = value; draw(); L.side.changed(); }
  }

  // “开始做”：取出这一件，当作一条消息发给 Claude；之后每做完一件，Stop 钩子自己接着给
  function start(id) {
    if (!L.reader.canSend()) { ui.toast('Claude 在忙，或者终端里还有没处理的内容，等它空下来再开始'); return; }
    begin({ action: 'take', id: id });
  }

  function inProgress() { return data.items.filter(function (item) { return item.state === 'doing'; }); } // Claude 合成一批做时有好几件
  function doing() { return inProgress()[0] || null; }
  function waiting() { return data.items.filter(function (item) { return item.state === 'waiting'; }); }

  function icon(name, label, onclick, size) { return el('button', { type: 'button', class: 'ltd-icon', title: label, 'aria-label': label, onclick: onclick }, [svg(name, size || 15)]); }

  function row(item, index) {
    if (editing === item.id) { return editor(item); }
    var wait = item.state === 'waiting';
    var said = pieces(item.text);
    var text = el('div', { class: 'ltd-text', text: said.text || '（只有附件）' });
    if (item.state !== 'done') { text.title = '点一下修改'; text.addEventListener('click', function () { if (!String(window.getSelection())) { editing = item.id; drawn = ''; draw(); } }); }
    var box = el('div', { class: 'ltd-row ltd-' + item.state }, [
      wait ? el('span', { class: 'ltd-grip', title: '拖动排顺序', 'aria-hidden': 'true' }, [el('span', { text: String(index + 1) })]) : el('span', { class: 'ltd-mark' }, item.state === 'done' ? [el('span', { text: '✓' })] : []),
      el('div', { class: 'ltd-main' }, [text, thumbs(said.files, 'ltd-files'),
        item.result ? el('div', { class: 'ltd-sub', text: item.result }) : null,
        item.by === 'claude' ? el('div', { class: 'ltd-sub', text: 'Claude 加的' }) : null]),
      el('div', { class: 'ltd-acts' }, wait ? [
        icon('now', '现在就发给 Claude，不等手上的做完', function () { sendNow(item); }),
        index ? icon('up', '提到最前', function () { act({ action: 'first', id: item.id }); }) : null,
        icon('close', '删掉', function () { act({ action: 'remove', id: item.id }); }),
      ] : item.state === 'doing' ? [
        el('button', { type: 'button', class: 'ltd-btn', text: '做完了', onclick: function () { act({ action: 'done', id: item.id }).then(function (body) { if (body) { startIfIdle(); } }); } }),
        icon('undo', '先放下，放回待办', function () { act({ action: 'reopen', id: item.id }); }),
      ] : [icon('undo', '重新排上', function () { act({ action: 'reopen', id: item.id }); }), icon('close', '删掉', function () { act({ action: 'remove', id: item.id }); })]),
    ]);
    box.dataset.id = item.id;
    if (wait) { drag(box, box.querySelector('.ltd-grip')); }
    return box;
  }

  function editor(item) {
    var area = el('textarea', { class: 'ltd-input ltd-edit', 'aria-label': '修改这一件' });
    area.value = item.text;
    function close() { editing = null; drawn = ''; draw(); }
    function keep() { var text = area.value.trim(); if (!text || text === item.text) { close(); return; } item.text = text; close(); act({ action: 'edit', id: item.id, text: text }); }
    area.addEventListener('keydown', function (event) {
      event.stopPropagation();
      if (event.isComposing) { return; }
      if (event.key === 'Escape') { event.preventDefault(); close(); } else if (enterKey(event)) { keep(); }
    });
    setTimeout(function () { area.style.height = Math.min(area.scrollHeight + 2, 320) + 'px'; area.focus(); }, 0);
    return el('div', { class: 'ltd-row ltd-editing' }, [area, el('div', { class: 'ltd-edit-acts' }, [
      el('button', { type: 'button', class: 'ltd-btn', text: '取消', onclick: close }), el('button', { type: 'button', class: 'ltd-btn primary', text: '保存', onclick: keep })])]);
  }

  // 按住左边的序号拖：手指、鼠标都行，松手时告诉服务器排到谁前面
  function drag(box, grip) {
    grip.addEventListener('pointerdown', function (event) {
      if (event.button) { return; }
      event.preventDefault();
      var pointer = event.pointerId;
      dragging = true;
      var offset = event.clientY - box.getBoundingClientRect().top;
      var next0 = box.nextElementSibling;
      box.classList.add('ltd-drag');
      function move(e) {
        if (e.pointerId !== pointer) { return; }
        box.style.transform = '';
        var around = Array.prototype.filter.call(box.parentNode.children, function (other) { return other !== box; });
        var middle = e.clientY - offset + box.offsetHeight / 2;
        var before = around.filter(function (other) { var rect = other.getBoundingClientRect(); return middle < rect.top + rect.height / 2; })[0] || null;
        if (before !== box.nextElementSibling) { box.parentNode.insertBefore(box, before); }
        box.style.transform = 'translateY(' + Math.round(e.clientY - offset - box.getBoundingClientRect().top) + 'px)';
      }
      function end(e) {
        if (e.pointerId !== pointer) { return; }
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', end, true);
        window.removeEventListener('pointercancel', end, true);
        box.classList.remove('ltd-drag');
        box.style.transform = '';
        dragging = false;
        var next = box.nextElementSibling;
        if (e.type === 'pointerup' && next !== next0) {
          var id = Number(box.dataset.id);
          var before = next ? Number(next.dataset.id) : null;
          var moved = data.items.filter(function (item) { return item.id === id; })[0];
          data.items = data.items.filter(function (item) { return item !== moved; });
          var at = data.items.findIndex(function (item) { return item.id === before; });
          data.items.splice(at < 0 ? data.items.length : at, 0, moved);
          act({ action: 'move', id: id, before: before });
        }
        drawn = '';
        draw();
      }
      // 听整个窗口的：行在列表里换位置时，按在它身上的捕获会丢
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', end, true);
      window.addEventListener('pointercancel', end, true);
    });
  }

  // 输入框上方的小列表：正在做的一行，等着的每件一行，能拖、能立刻发、能删；点文字到侧边栏里改
  function miniRow(item, index) {
    var said = pieces(item.text);
    var box = el('div', { class: 'ltd-row ltd-mrow' }, [
      el('span', { class: 'ltd-grip', title: '拖动排顺序' }, [el('span', { text: String(index + 1) })]),
      el('button', { type: 'button', class: 'ltd-mtext', text: said.text.replace(/\s*\n\s*/g, ' ') || '（只有附件）', onclick: function () { editing = item.id; drawn = ''; L.side.open('todos'); draw(); } }),
      thumbs(said.files, 'ltd-mfiles'),
      icon('now', '现在就发给 Claude，不等手上的做完', function () { sendNow(item); }),
      icon('close', '删掉', function () { act({ action: 'remove', id: item.id }); }),
    ]);
    box.dataset.id = item.id;
    drag(box, box.querySelector('.ltd-grip'));
    return box;
  }

  function drawMini(now, queue, ask) {
    mini.hidden = !miniWanted || (!now && !queue.length);
    var count = inProgress().length;
    var label = now ? (count > 1 ? '正在一起做 ' + count + ' 件：' : '正在做：') + L.todos.summary().doing : '待办 ' + queue.length + ' 件' + (ask ? '，等你回答完再做' : '');
    mini.classList.toggle('ltd-active', Boolean(now));
    mini.replaceChildren.apply(mini, [
      el('div', { class: 'ltd-mhead' }, [
        el('button', { type: 'button', class: 'ltd-mtoggle', 'aria-expanded': String(miniOpen && queue.length > 0), onclick: function () {
          miniOpen = !miniOpen;
          localStorage.setItem(MINI_PREF, miniOpen ? '1' : '0');
          drawn = '';
          draw();
        } }, [svg('todo', 15), el('span', { class: 'ltd-mlabel', text: label }), now && queue.length ? el('span', { class: 'ltd-mcount', text: '还有 ' + queue.length + ' 件' }) : null, queue.length ? svg('chevron', 13) : null]),
        !now && queue.length && L.reader.canSend() ? el('button', { type: 'button', class: 'ltd-btn primary', text: '开始做', onclick: function () { start(); } }) : null,
        icon('panel', '在侧边栏里看全部', function () { L.side.open('todos'); }),
      ]),
      miniOpen && queue.length ? el('div', { class: 'ltd-mlist' }, queue.map(miniRow)) : null,
    ].filter(Boolean));
  }

  function draw() {
    if (dragging) { return; }
    var now = doing();
    var queue = waiting();
    var done = data.items.filter(function (item) { return item.state === 'done'; }).sort(function (a, b) { return b.doneAt - a.doneAt; });
    var idle = L.reader.canSend();
    var ask = held();
    var signature = JSON.stringify([data, editing, showDone, idle, ask, miniWanted, ctx && ctx.id]);
    if (signature === drawn) { return; }
    drawMini(now, queue, ask);
    if (editing && drawn && list.contains(document.activeElement) && data.items.some(function (item) { return item.id === editing; })) { return; } // 正在改，别换掉它
    drawn = signature;
    list.replaceChildren.apply(list, [
      now ? el('div', { class: 'ltd-head', text: inProgress().length > 1 ? '正在一起做 · ' + inProgress().length : '正在做' }) : null,
    ].concat(inProgress().map(row), [
      queue.length ? el('div', { class: 'ltd-head' }, [el('span', { text: '等着做 · ' + queue.length }),
        !now && idle ? el('button', { type: 'button', class: 'ltd-btn primary', text: '开始做', onclick: function () { start(); } }) : null]) : null,
      ask ? el('div', { class: 'ltd-sub ltd-note ltd-ask', text: 'Claude 刚才问了你问题，所以没有自动开始。回答它，它做完会接着取；不用回答就点“开始做”。' }) : null,
      queue.length ? el('div', { class: 'ltd-queue' }, queue.map(row)) : null,
      !now && !queue.length ? el('div', { class: 'ls2-empty' }, [el('div', { text: '没有待办' }), el('div', { class: 'ltd-sub', text: 'Claude 忙的时候想到什么，先加在这里，不会打断它。它做完手上的，再来取后面的；能一起做的会合成一批。' })]) : null,
      now || queue.length ? el('label', { class: 'ltd-auto' }, [checkbox(), el('span', { text: '自动做：Claude 空着就开始，做完接着做后面的' })]) : null,
      (now || queue.length) && data.auto && !data.hook ? el('div', { class: 'ltd-sub ltd-note', text: '这个会话是加上这个功能之前开的，要开着这个网页，才会接着做下一件。关掉再恢复这个会话，就不用了。' }) : null,
      done.length ? el('button', { type: 'button', class: 'ltd-head ltd-toggle', 'aria-expanded': String(showDone), onclick: function () { showDone = !showDone; draw(); } }, [el('span', { text: '做完的 · ' + done.length }), svg('chevron', 13)]) : null,
    ], showDone ? done.map(row) : []).filter(Boolean));
  }

  function checkbox() {
    var box = el('input', { type: 'checkbox' });
    box.checked = data.auto;
    box.addEventListener('change', function () { act({ action: 'auto', auto: box.checked }).then(function (body) { if (body) { startIfIdle(); } }); });
    return box;
  }

  L.todos = {
    node: node,
    mini: mini,
    showMini: function (on) { if (on !== miniWanted) { miniWanted = on; draw(); } },
    tick: tick,
    add: add,
    enter: function (next) {
      var same = ctx && ctx.id === next.id;
      ctx = { id: next.id, key: next.key, session: next.session };
      if (same) { return; }
      asked += 1; // 上一个会话的回音不算数了
      busySeen = false;
      clearTimeout(settle);
      settle = null;
      editing = null;
      data = cache[next.id] || { auto: true, hook: true, items: [] };
      input.value = drafts[next.id] || '';
      grow();
      draw();
    },
    update: function (next, value) {
      if (!ctx || ctx.id !== next.id) { L.todos.enter(next); }
      ctx.session = next.session;
      if (!value || !Array.isArray(value.items)) { return; }
      cache[next.id] = value;
      data = value;
      draw();
      tick();
    },
    summary: function () {
      var now = doing();
      var left = waiting().length;
      return { doing: now ? pieces(now.text).text.replace(/^(?:>[^\n]*\n+)+/, '').split('\n')[0].slice(0, 80) || '引用的内容或附件' : '', waiting: left, open: left + inProgress().length };
    },
  };

  var style = document.createElement('style');
  style.textContent = [
    '.ltd { display: flex; flex-direction: column; min-height: 0; } .ltd[hidden] { display: none; }',
    '.ltd-new { flex: none; display: flex; align-items: flex-end; gap: 6px; margin: 12px 12px 4px; padding: 4px 4px 4px 0; border: 1px solid var(--lr-line); border-radius: 12px; background: var(--lr-card); }',
    '.ltd-new:focus-within { border-color: var(--lr-accent); }',
    '.ltd-input { flex: 1; min-width: 0; box-sizing: border-box; padding: 6px 4px 6px 12px; border: 0; outline: none; resize: none; background: transparent; color: var(--lr-fg); font: inherit; font-size: 14px; line-height: 1.45; }',
    '.ltd-add { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; border: 0; border-radius: 9px; background: var(--lr-accent); color: var(--lr-accent-fg); cursor: pointer; }',
    '.ltd-list { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 4px 12px 24px; }',
    '.ltd-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 28px; margin: 12px 2px 6px; font-size: 13px; font-weight: 600; color: var(--lr-fg); }',
    '.ltd-toggle { width: 100%; justify-content: flex-start; border: 0; padding: 0; background: none; color: var(--lr-muted); font: inherit; font-size: 13px; cursor: pointer; } .ltd-toggle[aria-expanded=true] svg { transform: rotate(90deg); }',
    '.ltd-row { position: relative; display: flex; align-items: flex-start; gap: 4px; padding: 8px 6px 8px 4px; margin-bottom: 6px; border: 1px solid var(--lr-line); border-radius: 11px; background: var(--lr-card); color: var(--lr-fg); }',
    '.ltd-doing { border-color: var(--lr-accent); }',
    '.ltd-done { border-color: transparent; background: none; color: var(--lr-muted); margin-bottom: 0; }',
    '.ltd-drag { z-index: 3; box-shadow: 0 8px 24px rgb(0 0 0 / .25); border-color: var(--lr-accent); }',
    '.ltd-grip { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 28px; min-height: 24px; align-self: stretch; color: var(--lr-muted); font-size: 12.5px; font-variant-numeric: tabular-nums; cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; }',
    '.ltd-drag .ltd-grip { cursor: grabbing; }',
    '.ltd-mark { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 22px; font-size: 13px; }',
    '.ltd-doing .ltd-mark::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--lr-accent); }',
    '.ltd-main { flex: 1; min-width: 0; padding-top: 1px; }',
    '.ltd-text { font-size: 14px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 5; overflow: hidden; cursor: text; }',
    '.ltd-done .ltd-text { -webkit-line-clamp: 2; cursor: default; }',
    '.ltd-sub { margin-top: 2px; color: var(--lr-muted); font-size: 12.5px; line-height: 1.5; overflow-wrap: anywhere; } .ltd-note { margin: 4px 2px 0; } .ltd-ask { margin: 0 2px 8px; }',
    '.ltd-files { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0 2px; } .ltd-done .ltd-files { opacity: .6; }',
    '.ltd-mfiles { flex: none; display: flex; gap: 4px; max-width: 40%; overflow: hidden; } .ltd-mfiles .lr-thumb { width: 26px; height: 26px; border-radius: 6px; } .ltd-mfiles .lr-thumb-file { width: auto; max-width: 110px; padding: 0 7px; }',
    '.ltd-acts { flex: none; display: flex; align-items: center; gap: 2px; }',
    '.ltd-icon { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 24px; padding: 0; border: 0; border-radius: 7px; background: none; color: var(--lr-muted); cursor: pointer; }',
    '.ltd-icon:hover { background: var(--lr-code); color: var(--lr-fg); }',
    '.ltd-btn { border: 1px solid var(--lr-line); border-radius: 8px; padding: 4px 10px; background: transparent; color: var(--lr-fg); font: inherit; font-size: 12.5px; font-weight: 400; cursor: pointer; white-space: nowrap; }',
    '.ltd-btn:hover { border-color: var(--lr-accent); } .ltd-btn.primary { border-color: var(--lr-accent); background: var(--lr-accent); color: var(--lr-accent-fg); }',
    '.ltd-editing { flex-direction: column; align-items: stretch; padding: 6px; } .ltd-edit { flex: none; width: 100%; padding: 4px 8px; } .ltd-edit-acts { display: flex; justify-content: flex-end; gap: 6px; }',
    '.ltd-mini { margin-bottom: 8px; border: 1px solid var(--lr-line); border-radius: 14px; background: var(--lr-card); color: var(--lr-fg); font-size: 13px; overflow: hidden; } .ltd-mini[hidden] { display: none; }',
    '.ltd-mini.ltd-active { border-color: var(--lr-accent); } .ltd-active .ltd-mtoggle > :first-child { color: var(--lr-accent); }',
    '.ltd-mhead { display: flex; align-items: center; gap: 4px; padding: 0 6px 0 0; }',
    '.ltd-mtoggle { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; min-height: 34px; padding: 0 4px 0 12px; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }',
    '.ltd-mtoggle > :not(.ltd-mlabel) { flex: none; } .ltd-mtoggle[aria-expanded=true] > :last-child { transform: rotate(90deg); }',
    '.ltd-mlabel, .ltd-mtext { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .ltd-mcount { color: var(--lr-muted); }',
    '.ltd-mlist { max-height: 168px; overflow-y: auto; overscroll-behavior: contain; border-top: 1px solid var(--lr-line); padding: 3px 6px 3px 4px; }',
    '.ltd-mrow { align-items: center; gap: 2px; min-height: 32px; padding: 0; margin: 0; border: 0; border-radius: 8px; } .ltd-mrow:hover { background: var(--lr-code); }',
    '.ltd-mtext { flex: 1; padding: 6px 4px; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }',
    '.ltd-auto { display: flex; align-items: center; gap: 8px; margin: 10px 2px 0; color: var(--lr-muted); font-size: 13px; cursor: pointer; } .ltd-auto input { accent-color: #d97757; width: 15px; height: 15px; margin: 0; }',
    '@media (max-width: 767px) { .ltd-input { font-size: 16px; } .ltd-add { width: 38px; height: 38px; } .ltd-icon { width: 38px; height: 36px; } .ltd-btn { padding: 8px 14px; font-size: 14px; } .ltd-text { font-size: 15px; } .ltd-grip { width: 36px; font-size: 14px; } .ltd-row { padding: 10px 6px 10px 2px; } .ltd-mini { font-size: 14px; } .ltd-mtoggle { min-height: 42px; } .ltd-mrow { min-height: 42px; padding: 0; } .ltd-mlist { max-height: 134px; } }',
  ].join('\n');
  document.head.appendChild(style);
})();
