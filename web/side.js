// 由 launcher.mjs 注入（defer），在 reader.js 之后执行。
// 右边的侧边栏（仿 Claude Code Desktop），三个页签：
// - 待办：排着队让 Claude 一件件做的事，见 todos.js。
// - 任务：这个会话的后台命令和子智能体。点一项看命令的输出、子智能体自己的对话过程，运行中的自动刷新。
//   数据见 transcript.mjs 的 tasks / task；阅读视图输入框上面的“N 个后台任务”和工具行的链接都打开这里。
// - 终端：当前项目文件夹里的一个普通 shell（CloudCLI 自带的 plain shell，用它自带的 xterm）。
//   也可以 ssh 到远程服务器（+ 旁边的箭头）。网页断开后 30 分钟内回来还接得上（CloudCLI 的规则）。
//   阅读视图里以 ! 开头的命令可以点一下在这里运行。
// 电脑上靠右停靠，工作区让出位置，可以拖左边缘改宽度；手机上盖住整个页面。宽度记在本机；
// 开没开、在哪个页签、看的哪个任务、哪个终端，每个会话各记各的，切走再切回来还是原样。
(function () {
  'use strict';

  var L = window.__cloudcliLocal;
  if (!L || !L.ui || !L.reader) { return; }
  var ui = L.ui;
  var el = ui.el;
  var R = L.reader;
  var svg = R.svg;

  var STORE = 'local-side';
  var WORKSPACE = '.fixed.inset-0.flex.bg-background';
  var TASK_STATUS = { running: '运行中', completed: '已完成', failed: '失败', killed: '已停止', lost: '已随 Claude 退出结束' };
  var mobile = window.matchMedia('(max-width: 767px)');

  var saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch (e) { saved = {}; }
  // open、tab 是现在这个会话的；各会话的存在 panels 里
  var state = { open: false, tab: 'tasks', width: Number(saved.width) || 400, tasks: [], tasksFor: null, tasksAt: 0, asking: false };
  var panels = saved.panels && typeof saved.panels === 'object' ? saved.panels : {}; // 会话 ID -> { open, tab, task, term, at }
  var byKey = {}; // 标签 -> 同样的内容：新对话还没有会话 ID、/clear 换了会话 ID 时靠它认
  var inherited = saved.open === true ? { open: true, tab: saved.tab } : null; // 以前所有会话共用一份：给打开页面后的第一个会话
  var current = null; // { id, key, session }：state 里是哪个会话的
  var taskCache = {}; // 标签或会话 -> 上次读到的任务，切回来先显示它
  var taskView = null; // 打开的详情：{ id, epoch, rev, items, order, timer, task, output, missing }；null 是列表
  var parts = {};
  var root = null;

  function save() {
    if (current && current.id) {
      var entry = { open: state.open, tab: state.tab, task: taskView ? taskView.id : null, term: termOf(), at: Date.now() };
      if (current.key) { byKey[current.key] = entry; }
      if (current.session) { panels[current.session] = entry; }
    }
    var ids = Object.keys(panels).sort(function (a, b) { return (panels[b].at || 0) - (panels[a].at || 0); });
    ids.slice(200).forEach(function (id) { delete panels[id]; });
    try { localStorage.setItem(STORE, JSON.stringify({ width: state.width, panels: panels })); } catch (e) { /* 无痕模式 */ }
  }

  function termOf() {
    var entry = current && current.projectPath && termStore[current.projectPath];
    return (entry && entry.active) || null;
  }

  // 换到了别的会话：放下原来的（每次改动时已经记好），换上这个会话自己的
  function enter(ctx) {
    var before = current;
    var same = before && before.id === ctx.id;
    current = { id: ctx.id, key: ctx.key, session: ctx.session, projectPath: ctx.projectPath };
    if (same) {
      if (before.session !== ctx.session && ctx.session) { save(); } // 新对话有了会话 ID，或 /clear 换了一个：还是这个标签
      return;
    }
    if (before && state.open && state.tab === 'tasks' && !taskView) { markSeen(state.tasks); } // 看着列表离开的，都算看过
    var entry = (ctx.key && byKey[ctx.key]) || (ctx.session && panels[ctx.session]) || inherited
      || (before && !before.id ? { open: state.open, tab: state.tab } : null) // 标签刚出现，之前开的就是它的
      || { open: false, tab: state.tab };
    inherited = null;
    var wasOpen = state.open;
    state.open = entry.open === true && !mobile.matches; // 手机上侧栏盖住对话，换会话时不自己弹出来
    state.tab = entry.tab === 'terminal' || entry.tab === 'todos' ? entry.tab : 'tasks';
    if (L.todos) { L.todos.enter(ctx); }
    closeTask();
    state.tasksFor = ctx.id;
    state.tasks = taskCache[ctx.id] || [];
    state.tasksAt = state.tasks.length ? 1 : 0; // 先显示上次的，下面马上读新的
    if (parts.tasksPane) { parts.tasksPane.dataset.for = ''; }
    if (state.open && state.tab === 'tasks' && entry.task) { openTask(entry.task); }
    var terms = ctx.projectPath && termStore[ctx.projectPath];
    if (terms && entry.term && terms.list.some(function (item) { return item.id === entry.term; })) { terms.active = entry.term; }
    if (parts.termBody && shownProject === ctx.projectPath) { showProject(shownProject); }
    notifyTasks();
    pollTasks();
    if (wasOpen !== state.open) { relayout(); }
  }

  // 侧栏跟着当前标签：它的终端（key）或会话
  function context() {
    if (!document.getElementById('local-tabs') || ui.homeOpen()) { return null; }
    var key = ui.pageTabKey() || null;
    var session = L.currentSessionId ? L.currentSessionId() : null;
    var project = ui.currentProject ? ui.currentProject() : null;
    return { key: key, session: session, id: key || session || '', projectPath: project && (project.fullPath || project.path) || null, projectName: project && (project.displayName || project.name) || '' };
  }

  function taskQuery(ctx) {
    return ctx.key ? 'key=' + encodeURIComponent(ctx.key) : ctx.session ? 'session=' + encodeURIComponent(ctx.session) : '';
  }

  // ---------- 外壳 ----------
  function build() {
    parts.tasksTab = el('button', { type: 'button', class: 'ls2-tab', onclick: function () { show('tasks'); } });
    parts.termTab = el('button', { type: 'button', class: 'ls2-tab', onclick: function () { show('terminal'); } }, [svg('terminal', 15), el('span', { text: '终端' })]);
    parts.tasksPane = el('div', { class: 'ls2-pane ls2-tasks', onclick: R.onPathClick });
    parts.termPane = el('div', { class: 'ls2-pane ls2-term' });
    parts.todoTab = el('button', { type: 'button', class: 'ls2-tab', onclick: function () { show('todos'); } });
    parts.todoPane = L.todos ? L.todos.node : el('div');
    parts.grip = el('div', { class: 'ls2-grip', title: '拖动改宽度' });
    root = el('div', { id: 'local-side', class: 'lr-scope', 'aria-label': '侧边栏' }, [
      parts.grip,
      el('div', { class: 'ls2-head' }, [
        el('div', { class: 'ls2-tabs', role: 'tablist' }, [parts.todoTab, parts.tasksTab, parts.termTab]),
        el('button', { type: 'button', class: 'ls2-icon', title: '收起侧边栏', 'aria-label': '收起侧边栏', onclick: function () { setOpen(false); } }, [svg('close', 17)]),
      ]),
      parts.todoPane,
      parts.tasksPane,
      parts.termPane,
    ]);
    parts.backdrop = el('div', { id: 'local-side-backdrop', onclick: function () { setOpen(false); } });
    document.body.append(parts.backdrop, root);
    installGrip();
  }

  function installGrip() {
    var start = null;
    parts.grip.addEventListener('pointerdown', function (event) {
      start = { x: event.clientX, width: state.width };
      parts.grip.setPointerCapture(event.pointerId);
      document.documentElement.classList.add('local-side-dragging');
    });
    parts.grip.addEventListener('pointermove', function (event) {
      if (!start) { return; }
      state.width = Math.max(300, Math.min(Math.round(window.innerWidth * 0.6), start.width + start.x - event.clientX));
      applyWidth();
    });
    function end() {
      if (!start) { return; }
      start = null;
      document.documentElement.classList.remove('local-side-dragging');
      save();
      relayout();
    }
    parts.grip.addEventListener('pointerup', end);
    parts.grip.addEventListener('pointercancel', end);
  }

  function applyWidth() {
    document.documentElement.style.setProperty('--local-side-w', state.width + 'px');
  }

  // 工作区宽度变了：让阅读视图、主终端马上重新量一次
  function relayout() {
    setTimeout(function () { window.dispatchEvent(new Event('resize')); }, 0);
    setTimeout(fitTerminal, 50);
  }

  function setOpen(open) {
    if (state.open === open) { sync(); return; }
    if (!open && state.tab === 'tasks' && !taskView) { markSeen(state.tasks); } // 看过列表再收起：都算看过了
    state.open = open;
    save();
    sync();
    relayout();
  }

  function show(tab, taskId) {
    if (state.open && state.tab === 'tasks' && tab !== 'tasks' && !taskView) { markSeen(state.tasks); }
    state.tab = tab;
    save();
    if (!state.open) { state.open = true; save(); relayout(); }
    if (tab === 'tasks' && taskId !== undefined) { openTask(taskId); }
    save();
    sync();
    if (tab === 'terminal') { startTerminal(); }
  }

  function syncButton(usable) {
    var bar = document.getElementById('local-tabs');
    if (!bar) { return; }
    var button = document.getElementById('local-side-toggle');
    if (!button) {
      button = el('button', { type: 'button', id: 'local-side-toggle', class: 'lt-side', title: '侧边栏：待办、后台任务、终端', 'aria-label': '侧边栏',
        onclick: function () { setOpen(!state.open); if (state.open && state.tab === 'terminal') { startTerminal(); } } }, [svg('sidebar', 18), el('span', { class: 'lt-side-dot', hidden: true })]);
      var reader = document.getElementById('local-reader-toggle');
      var upload = bar.querySelector('.lt-upload');
      bar.insertBefore(button, reader ? reader.nextSibling : upload || null);
    }
    button.hidden = !usable;
    button.classList.toggle('active', usable && state.open);
    var toggle = document.getElementById('local-reader-toggle'); // 固定排在阅读/终端切换按钮后面，不管谁先加载出来
    if (toggle && toggle.parentNode === bar && toggle.nextSibling !== button) { bar.insertBefore(button, toggle.nextSibling); }
    var running = state.tasks.some(function (task) { return task.status === 'running'; });
    var dot = button.querySelector('.lt-side-dot');
    var fresh = state.tasks.filter(isNews);
    if (dot) { dot.hidden = !fresh.length || state.open; } // 有新开始或刚结束、还没看过的才亮
    button.title = '侧边栏：待办、后台任务、终端' + (fresh.length ? '\n' + fresh.length + ' 个任务有变化' : running ? '\n有任务在运行' : '');
  }

  function sync() {
    var ctx = context();
    var usable = Boolean(ctx);
    if (ctx && (!current || current.id !== ctx.id || current.session !== ctx.session || current.projectPath !== ctx.projectPath)) { enter(ctx); }
    syncButton(usable);
    var shown = usable && state.open;
    var html = document.documentElement;
    if (html.classList.contains('local-side-shown') !== shown) {
      html.classList.toggle('local-side-shown', shown);
      notifyTasks(); // 输入框上面那一条的“查看 / 收起”跟着变
    }
    html.classList.toggle('local-side-docked', shown && !mobile.matches);
    if (!shown) { return; }
    if (!root) { build(); applyWidth(); }
    root.classList.toggle('lr-dark', html.classList.contains('dark'));
    parts.tasksTab.classList.toggle('active', state.tab === 'tasks');
    parts.termTab.classList.toggle('active', state.tab === 'terminal');
    parts.todoTab.classList.toggle('active', state.tab === 'todos');
    parts.todoPane.hidden = state.tab !== 'todos';
    parts.tasksPane.hidden = state.tab !== 'tasks';
    var todo = L.todos ? L.todos.summary() : null;
    var todoLabel = todo && todo.open ? '待办 · ' + todo.open : '待办';
    if (parts.todoTab.dataset.label !== todoLabel) {
      parts.todoTab.dataset.label = todoLabel;
      parts.todoTab.replaceChildren(svg('todo', 15), el('span', { text: todoLabel }));
    }
    parts.termPane.hidden = state.tab !== 'terminal';
    var running = state.tasks.filter(function (task) { return task.status === 'running'; }).length;
    var label = running ? '任务 · ' + running : '任务';
    if (parts.tasksTab.dataset.label !== label) {
      parts.tasksTab.dataset.label = label;
      parts.tasksTab.replaceChildren(svg('layers', 15), el('span', { text: label }));
    }
    if (state.tab === 'tasks' && !taskView && parts.tasksPane.dataset.for !== state.tasksFor + ':' + state.tasksAt) { renderTaskList(); }
    // 刷新后侧栏还停在终端、或者切到了别的项目：显示这个项目的终端
    if (state.tab === 'terminal' && ctx.projectPath && (ctx.projectPath !== shownProject || !parts.termBody)) { startTerminal(); }
    if (shownProject && live.size) { live.forEach(function (inst) { if (inst.dark !== isDark()) { inst.dark = isDark(); inst.xterm.options.theme = terminalTheme(); } }); }
  }

  // ---------- 任务 ----------
  function pollTasks() {
    var ctx = context();
    if (!ctx || !ctx.id || document.hidden || state.asking === ctx.id) { return; } // 正在问的是别的会话就不等它
    if (!current || ctx.id !== current.id) { sync(); return; } // enter 里会接着读
    state.asking = ctx.id;
    ui.api('/__local/tasks?' + taskQuery(ctx)).then(function (result) {
      if (state.tasksFor !== ctx.id || !result.ok || !result.body || !Array.isArray(result.body.tasks)) { return; }
      state.tasks = taskCache[ctx.id] = result.body.tasks;
      state.tasksAt = Date.now();
      baseline(ctx.id, state.tasks);
      if (L.todos) { L.todos.update(ctx, result.body.todos); }
      notifyTasks();
      sync();
    }).finally(function () { if (state.asking === ctx.id) { state.asking = false; } });
  }

  // ---------- 看过没有 ----------
  // 每个任务记着上次看到时的状态；新开始的、状态变了的（跑完、失败、停了）亮一个橙点。
  // 点开那个任务，或者看过列表再离开，就灭了。每个会话分开记在本机。
  var SEEN = 'local-side-seen';
  var seenTasks = {};
  try { seenTasks = JSON.parse(localStorage.getItem(SEEN) || '{}') || {}; } catch (e) { seenTasks = {}; }

  function saveSeen() {
    var ids = Object.keys(seenTasks).sort(function (a, b) { return (seenTasks[b].at || 0) - (seenTasks[a].at || 0); });
    ids.slice(60).forEach(function (id) { delete seenTasks[id]; });
    try { localStorage.setItem(SEEN, JSON.stringify(seenTasks)); } catch (e) { /* 存不下就算了 */ }
  }

  // 第一次在这个浏览器里看这个会话：已经结束的旧任务不算新的。任务没了的顺便清掉。
  function baseline(id, tasks) {
    var entry = seenTasks[id];
    if (!entry) {
      entry = seenTasks[id] = { at: Date.now(), tasks: {} };
      tasks.forEach(function (task) { if (task.status !== 'running') { entry.tasks[task.id] = task.status; } });
      saveSeen();
      return;
    }
    var known = {};
    tasks.forEach(function (task) { if (entry.tasks[task.id]) { known[task.id] = entry.tasks[task.id]; } });
    if (Object.keys(known).length !== Object.keys(entry.tasks).length) { entry.tasks = known; saveSeen(); }
  }

  function isNews(task) {
    var entry = seenTasks[state.tasksFor];
    return Boolean(entry) && entry.tasks[task.id] !== task.status;
  }

  function markSeen(tasks) {
    var entry = seenTasks[state.tasksFor];
    if (!entry || !tasks.some(isNews)) { return; }
    tasks.forEach(function (task) { entry.tasks[task.id] = task.status; });
    entry.at = Date.now();
    saveSeen();
    parts.tasksPane && (parts.tasksPane.dataset.for = '');
  }

  function notifyTasks() { window.dispatchEvent(new Event('local-side-tasks')); }

  function duration(ms) {
    if (!(ms >= 0)) { return ''; }
    var seconds = Math.round(ms / 1000);
    if (seconds < 60) { return seconds + ' 秒'; }
    var minutes = Math.floor(seconds / 60);
    if (minutes < 60) { return minutes + ' 分 ' + (seconds % 60) + ' 秒'; }
    return Math.floor(minutes / 60) + ' 小时 ' + (minutes % 60) + ' 分';
  }

  function taskTime(task) {
    if (task.status === 'running') { return task.startedAt ? '已运行 ' + duration(Date.now() - task.startedAt) : ''; }
    if (task.durationMs) { return '用时 ' + duration(task.durationMs); }
    return task.startedAt && task.endedAt ? '用时 ' + duration(task.endedAt - task.startedAt) : '';
  }

  var AGENT_TYPES = { Explore: '找代码', Plan: '做方案', 'web-fetch': '读网页', fork: '带着上文的分身', 'claude-code-guide': 'Claude Code 答疑' };
  function kindLabel(task) {
    if (task.kind === 'command') { return '后台命令'; }
    // agentType 是种类，不是名字：绝大多数都是 general-purpose（通用），写出来没有用，只标特别的那几种
    var type = task.agentType && task.agentType !== 'general-purpose' ? AGENT_TYPES[task.agentType] || task.agentType : '';
    return '子智能体' + (type ? '（' + type + '）' : '') + (task.background ? ' · 后台' : '');
  }

  function taskRow(task) {
    var command = task.kind === 'command';
    var fresh = isNews(task);
    return el('button', { type: 'button', class: 'lr-task-row ' + (command ? 'ls2-command' : 'ls2-agent') + (task.status === 'running' ? ' ls2-running' : ''), onclick: function () { openTask(task.id); } }, [
      el('span', { class: 'ls2-kind' }, [svg(command ? 'shell' : 'agent', 16), fresh ? el('span', { class: 'ls2-news', title: task.status === 'running' ? '新开始的' : '刚结束，还没看过' }) : null]),
      el('span', { class: 'lr-task-main' }, [
        el('span', { class: 'lr-task-name', text: task.description || (task.kind === 'command' ? '后台命令' : '子智能体') }),
        command && task.detail ? el('span', { class: 'ls2-code', text: task.detail.split('\n')[0] }) : null,
        el('span', { class: 'lr-task-sub', text: [command ? '' : kindLabel(task), taskTime(task)].filter(Boolean).join(' · ') }),
      ]),
      el('span', { class: 'lr-task-status lr-' + task.status, text: TASK_STATUS[task.status] || task.status }),
    ]);
  }

  function renderTaskList() {
    // 子智能体和后台命令分开列，各自在跑的排前面；两种都有时上面可以只看一种
    var agents = state.tasks.filter(function (task) { return task.kind !== 'command'; });
    var commands = state.tasks.filter(function (task) { return task.kind === 'command'; });
    var both = agents.length && commands.length;
    var filter = both ? state.filter || 'all' : 'all';
    function section(title, list, kind) {
      if (!list.length || (filter !== 'all' && filter !== kind)) { return []; }
      var running = list.filter(function (task) { return task.status === 'running'; });
      var rest = list.filter(function (task) { return task.status !== 'running'; });
      return [
        el('div', { class: 'lr-task-group' }, [el('span', { text: title }), el('span', { class: 'ls2-count', text: running.length ? running.length + ' 个在运行，共 ' + list.length + ' 个' : list.length + ' 个' }),
          list.some(isNews) ? el('button', { type: 'button', class: 'ls2-read', title: '这一类的橙点都灭掉', text: '全部已读', onclick: function () { markSeen(list); notifyTasks(); sync(); } }) : null]),
        el('div', { class: 'lr-task-list' }, running.concat(rest).map(taskRow)),
      ];
    }
    function tab(value, label, list) {
      return el('button', { type: 'button', class: filter === value ? 'active' : '', 'aria-pressed': filter === value ? 'true' : 'false', onclick: function () { state.filter = value; renderTaskList(); } },
        [el('span', { text: label }), list.some(isNews) && filter !== value ? el('span', { class: 'ls2-news' }) : null]);
    }
    var old = parts.tasksPane.querySelector('.lr-task-body');
    var top = old && !taskView ? old.scrollTop : 0;
    parts.tasksPane.dataset.for = state.tasksFor + ':' + state.tasksAt;
    parts.tasksPane.replaceChildren(el('div', { class: 'lr-task-body' }, state.tasks.length ? [
      both ? el('div', { class: 'ls2-filter', role: 'group', 'aria-label': '只看一种' }, [tab('all', '全部', []), tab('agent', '子智能体', agents), tab('command', '后台命令', commands)]) : null,
    ].concat(section('子智能体', agents, 'agent'), section('后台命令', commands, 'command')) : [el('div', { class: 'ls2-empty', text: state.tasksAt ? '这个会话还没有后台命令或子智能体' : '读取中…' })]));
    parts.tasksPane.querySelector('.lr-task-body').scrollTop = top;
  }

  function openTask(id) {
    if (taskView && taskView.timer) { clearTimeout(taskView.timer); }
    if (id === null) {
      taskView = null;
      parts.tasksPane && (parts.tasksPane.dataset.for = '');
      save();
      if (root) { renderTaskList(); }
      pollTasks();
      return;
    }
    taskView = { id: id, epoch: null, rev: 0, items: new Map(), order: [], timer: null, task: null };
    markSeen(state.tasks.filter(function (task) { return task.id === id; }));
    if (!root) { build(); applyWidth(); }
    save();
    renderTaskDetail();
    pollTask();
  }

  function closeTask() {
    if (taskView && taskView.timer) { clearTimeout(taskView.timer); }
    taskView = null;
  }

  function renderTaskDetail() {
    var task = taskView.task || state.tasks.find(function (item) { return item.id === taskView.id; }) || {};
    markSeen(state.tasks.filter(function (item) { return item.id === taskView.id; })); // 看着它跑完的，不用再提醒
    var body = el('div', { class: 'lr-task-body' });
    body.appendChild(el('div', { class: 'ls2-detail-head' }, [
      el('button', { type: 'button', class: 'ls2-icon', title: '返回列表', 'aria-label': '返回列表', onclick: function () { openTask(null); } }, [svg('back', 17)]),
      el('div', { class: 'ls2-detail-title', text: task.description || '后台任务' }),
    ]));
    body.appendChild(el('div', { class: 'lr-task-meta' }, [
      el('span', { class: 'lr-task-status lr-' + (task.status || 'running'), text: TASK_STATUS[task.status] || '' }),
      el('span', { text: [kindLabel(task), taskTime(task), task.tokens ? task.tokens + ' tokens' : ''].filter(Boolean).join(' · ') }),
    ]));
    if (task.summary) { body.appendChild(el('div', { class: 'ls2-muted', text: task.summary })); }
    if (task.detail) {
      body.appendChild(el('details', { class: 'lr-tool' }, [
        el('summary', {}, [el('span', { class: 'lr-tool-label', text: task.kind === 'command' ? '命令' : '交给它的任务' }), svg('chevron', 14)]),
        el('div', { class: 'lr-tool-body' }, [el('pre', { class: 'lr-pre ls2-links', text: task.detail })]),
      ]));
    }
    if (task.kind === 'command') {
      var output = taskView.output;
      body.appendChild(el('pre', { class: 'lr-pre lr-task-output ls2-links', text: output ? (output.cut ? '…（只显示最后 64 KB）\n' : '') + (output.text || '（还没有输出）') : taskView.task ? '读不到输出文件（可能已经被清理）' : '读取中…' }));
    } else {
      var list = el('div', { class: 'lr-task-transcript' });
      taskView.order.forEach(function (id) {
        var item = taskView.items.get(id);
        if (!item) { return; }
        var node = R.renderItem(item);
        node.classList.add('lr-item', 'lr-' + item.kind);
        list.appendChild(node);
      });
      if (!taskView.order.length) { list.appendChild(el('div', { class: 'ls2-muted', text: taskView.missing ? '读不到它的对话记录' : '读取中…' })); }
      body.appendChild(list);
    }
    // 重画时保持滚动位置和展开状态；本来在最底下就跟着新内容
    var old = parts.tasksPane.querySelector('.lr-task-body');
    var atBottom = !old || old.scrollHeight - old.scrollTop - old.clientHeight < 40;
    var top = old ? old.scrollTop : 0;
    var open = old ? Array.prototype.map.call(old.querySelectorAll('details'), function (node) { return node.open; }) : [];
    parts.tasksPane.dataset.for = '';
    parts.tasksPane.replaceChildren(body);
    Array.prototype.forEach.call(body.querySelectorAll('details'), function (node, index) { if (open[index]) { node.open = true; } });
    body.querySelectorAll('.ls2-links').forEach(R.linkPaths);
    body.scrollTop = atBottom ? body.scrollHeight : top;
  }

  function pollTask() {
    var current = taskView;
    var ctx = context();
    if (!current || !ctx) { return; }
    ui.api('/__local/task?' + taskQuery(ctx) + '&id=' + encodeURIComponent(current.id) + '&epoch=' + encodeURIComponent(current.epoch || '') + '&since=' + current.rev).then(function (result) {
      if (taskView !== current) { return; }
      if (!result.ok || !result.body) {
        current.missing = true;
      } else {
        current.task = result.body.task;
        current.output = result.body.output;
        var snapshot = result.body.transcript;
        current.missing = !snapshot;
        if (snapshot && !snapshot.same) {
          if (snapshot.epoch !== current.epoch) { current.items = new Map(); current.epoch = snapshot.epoch; }
          current.rev = snapshot.rev;
          (snapshot.items || []).forEach(function (item) { current.items.set(item.id, item); });
          if (snapshot.order) { current.order = snapshot.order.filter(function (id) { return current.items.has(id); }); }
        }
      }
      if (state.tab === 'tasks' && state.open) { renderTaskDetail(); }
      var running = current.task && current.task.status === 'running';
      current.timer = setTimeout(pollTask, running ? 1500 : 6000);
    });
  }

  // ---------- 终端：每个项目可以开好几个，分别起名、关掉 ----------
  // 每个终端是 CloudCLI 的一个 plain shell，sessionId 是 local-side、local-side-2……；同一项目同一 ID 断开 30 分钟内重连还是它。
  // 哪个项目开了哪几个、叫什么、看的是哪个，记在本机（local-side-terms），刷新后接回去。关掉会让 launcher 结束那个 shell。
  var SHELL_COMMAND = 'exec "${SHELL:-/bin/zsh}" -l';
  // 远程的：用系统的 ssh（别名、密钥、ProxyJump 照 ~/.ssh/config），需要密码或确认指纹就在终端里输。dir 是登录后进哪个文件夹
  var HOST = /^(?!-)[A-Za-z0-9_.@:%+-]+$/;
  function quote(text) { return "'" + String(text).replace(/'/g, "'\\''") + "'"; }
  function commandOf(item) {
    if (!item || !item.host) { return SHELL_COMMAND; }
    var enterDir = item.dir ? ' ' + quote('exec sh -c ' + quote('cd -- ' + quote(item.dir) + '; exec "${SHELL:-/bin/sh}" -l')) : '';
    return 'exec /usr/bin/ssh -t -o ServerAliveInterval=15 -o ConnectTimeout=15 -- ' + quote(item.host) + enterDir;
  }
  function termItem(projectPath, id) {
    var entry = termStore[projectPath];
    return (entry && entry.list.find(function (item) { return item.id === id; })) || null;
  }
  var TERMS = 'local-side-terms';
  var termStore = {};
  try { termStore = JSON.parse(localStorage.getItem(TERMS) || '{}') || {}; } catch (e) { termStore = {}; }
  var live = new Map(); // 项目路径 + '\n' + ID -> 终端实例
  var xtermLoading = null;
  var shownProject = null;

  function saveTerms() {
    try { localStorage.setItem(TERMS, JSON.stringify(termStore)); } catch (e) { /* 无痕模式 */ }
  }

  // 第一次在这个项目打开终端时给一个；之后全关了就是空的，点 + 再开
  function projectTerms(projectPath) {
    var entry = termStore[projectPath];
    if (!entry || !Array.isArray(entry.list)) {
      entry = { list: [{ id: 'local-side', name: '终端 1' }], active: 'local-side', next: 2 };
      termStore[projectPath] = entry;
      saveTerms();
    }
    if (entry.list.length && !entry.list.some(function (item) { return item.id === entry.active; })) { entry.active = entry.list[0].id; }
    return entry;
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var node = document.createElement('script');
      node.src = src;
      node.onload = resolve;
      node.onerror = reject;
      document.head.appendChild(node);
    });
  }

  function loadXterm() {
    if (!xtermLoading) {
      var css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = '/__local/vendor/xterm.css';
      document.head.appendChild(css);
      xtermLoading = loadScript('/__local/vendor/xterm.js').then(function () { return loadScript('/__local/vendor/addon-fit.js'); });
    }
    return xtermLoading;
  }

  function isDark() { return document.documentElement.classList.contains('dark'); }

  function terminalTheme() {
    return isDark()
      ? { background: '#1f1e1d', foreground: '#f5f4ee', cursor: '#f5f4ee', selectionBackground: '#4a4842' }
      : { background: '#ffffff', foreground: '#141413', cursor: '#141413', selectionBackground: '#d9d4c7' };
  }

  function instanceOf(projectPath, id) { return live.get(projectPath + '\n' + id) || null; }

  function activeInstance() {
    if (!shownProject) { return null; }
    var entry = projectTerms(shownProject);
    return entry.list.length ? instanceOf(shownProject, entry.active) : null;
  }

  function createInstance(projectPath, id) {
    var Terminal = window.Terminal;
    var Fit = window.FitAddon && (window.FitAddon.FitAddon || window.FitAddon);
    var inst = { projectPath: projectPath, id: id, ws: null, ready: false, queue: [], size: '', exited: false, dark: isDark() };
    inst.box = el('div', { class: 'ls2-term-box', hidden: true });
    parts.termBody.appendChild(inst.box);
    inst.xterm = new Terminal({
      fontSize: 13, fontFamily: 'Menlo, Monaco, "SF Mono", Consolas, monospace', cursorBlink: true, scrollback: 5000,
      theme: terminalTheme(), macOptionIsMeta: true,
    });
    inst.fit = new Fit();
    inst.xterm.loadAddon(inst.fit);
    inst.xterm.open(inst.box);
    inst.xterm.onData(function (data) { sendInput(inst, withCtrl(data)); });
    new ResizeObserver(function () { fitInstance(inst); }).observe(inst.box);
    live.set(projectPath + '\n' + id, inst);
    connectInstance(inst, false);
    return inst;
  }

  function fitInstance(inst) {
    if (!inst || inst.box.hidden || !inst.box.clientWidth || parts.termPane.hidden) { return; }
    try { inst.fit.fit(); } catch (e) { return; }
    var size = inst.xterm.cols + 'x' + inst.xterm.rows;
    if (size !== inst.size && inst.ws && inst.ws.readyState === 1) {
      inst.size = size;
      inst.ws.send(JSON.stringify({ type: 'resize', cols: inst.xterm.cols, rows: inst.xterm.rows }));
    }
  }

  function fitTerminal() { fitInstance(activeInstance()); }

  function connectInstance(inst, restart) {
    if (inst.ws) {
      var old = inst.ws;
      inst.ws = null;
      try { old.close(); } catch (e) { /* 已经关了 */ }
    }
    if (restart) { inst.xterm.reset(); }
    inst.ready = false;
    inst.exited = false;
    inst.size = '';
    var token = ui.authToken ? ui.authToken() : '';
    var url = (location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/shell' + (token ? '?token=' + encodeURIComponent(token) : '');
    var Native = L.NativeWebSocket || window.WebSocket;
    var ws = new Native(url);
    ws.__localSide = true; // ui.js 的 Shell 连接处理不管这条
    inst.ws = ws;
    ws.addEventListener('open', function () {
      if (inst.ws !== ws) { return; }
      if (!inst.box.hidden) { try { inst.fit.fit(); } catch (e) { /* 还没显示 */ } }
      inst.size = inst.xterm.cols + 'x' + inst.xterm.rows;
      ws.send(JSON.stringify({
        type: 'init', projectPath: inst.projectPath, sessionId: inst.id, hasSession: false, provider: 'plain-shell', isPlainShell: true,
        initialCommand: commandOf(termItem(inst.projectPath, inst.id)), cols: inst.xterm.cols, rows: inst.xterm.rows, forceRestart: Boolean(restart),
      }));
      setTimeout(function () { if (inst.ws === ws) { markReady(inst); } }, 600);
    });
    ws.addEventListener('message', function (event) {
      if (inst.ws !== ws) { return; }
      var message;
      try { message = JSON.parse(event.data); } catch (e) { return; }
      if (message.type === 'output' && typeof message.data === 'string') {
        inst.xterm.write(message.data);
        if (/Process exited with code/.test(message.data)) { inst.exited = true; renderTermBar(); }
        if (!inst.ready) { setTimeout(function () { if (inst.ws === ws) { markReady(inst); } }, 150); }
      } else if (message.type === 'error') {
        inst.xterm.write('\r\n\x1b[31m' + (message.message || '出错了') + '\x1b[0m\r\n');
      }
    });
    ws.addEventListener('close', function () {
      if (inst.ws !== ws) { return; }
      inst.ws = null;
      inst.ready = false;
      renderTermBar();
    });
    renderTermBar();
  }

  function markReady(inst) {
    if (inst.ready) { return; }
    inst.ready = true;
    renderTermBar();
    var queue = inst.queue;
    inst.queue = [];
    queue.forEach(function (data) { sendInput(inst, data); });
  }

  function sendInput(inst, data) {
    if (inst.ws && inst.ws.readyState === 1 && inst.ready) {
      inst.ws.send(JSON.stringify({ type: 'input', data: data }));
    } else {
      inst.queue.push(data);
      if (!inst.ws) { connectInstance(inst, false); }
    }
  }

  // 打开终端页签：加载 xterm，显示当前项目的终端（没开过就开第一个）
  function startTerminal() {
    var ctx = context();
    if (!ctx || !ctx.projectPath) { return Promise.resolve(null); }
    if (!root) { build(); applyWidth(); }
    if (!parts.termBody) {
      parts.termBar = el('div', { class: 'ls2-term-bar' });
      parts.termBody = el('div', { class: 'ls2-term-body' });
      parts.termPane.replaceChildren(parts.termBar, parts.termBody, keyRow());
    }
    return loadXterm().then(function () {
      if (!window.Terminal) { throw new Error('xterm 没加载上'); }
      showProject(ctx.projectPath);
      return activeInstance();
    }).catch(function () {
      parts.termBody.replaceChildren(el('div', { class: 'ls2-muted ls2-pad', text: '终端打不开：重启 launcher 后再试' }));
      return null;
    });
  }

  function showProject(projectPath) {
    shownProject = projectPath;
    var entry = projectTerms(projectPath);
    if (entry.list.length && !instanceOf(projectPath, entry.active)) { createInstance(projectPath, entry.active); }
    live.forEach(function (inst) {
      var visible = inst.projectPath === projectPath && inst.id === entry.active;
      if (inst.box.hidden === visible) { inst.box.hidden = !visible; }
      if (inst.dark !== isDark()) { inst.dark = isDark(); inst.xterm.options.theme = terminalTheme(); }
    });
    var empty = parts.termBody.querySelector('.ls2-term-empty');
    if (!entry.list.length && !empty) {
      parts.termBody.appendChild(el('div', { class: 'ls2-term-empty' }, [
        el('div', { class: 'ls2-muted', text: '这个项目没有开着的终端' }),
        el('div', { class: 'ls2-empty-actions' }, [
          el('button', { type: 'button', class: 'ls2-text-btn', onclick: function () { newTerminal(); } }, [svg('plus', 14), el('span', { text: '本地终端' })]),
          el('button', { type: 'button', class: 'ls2-text-btn', onclick: function (event) { toggleTermMenu(event.currentTarget); } }, [svg('server', 14), el('span', { text: '连接服务器' })]),
        ]),
      ]));
    } else if (entry.list.length && empty) {
      empty.remove();
    }
    renderTermBar();
    setTimeout(fitTerminal, 0);
  }

  // options：{ host, dir, name }；不给就是本地终端
  function newTerminal(options) {
    options = options || {};
    if (!shownProject) { return null; }
    var entry = projectTerms(shownProject);
    var n = entry.next || entry.list.length + 1;
    var id = n === 1 ? 'local-side' : 'local-side-' + n;
    while (entry.list.some(function (item) { return item.id === id; })) { n += 1; id = 'local-side-' + n; }
    entry.next = n + 1;
    var item = { id: id, name: options.name || '终端 ' + n };
    if (options.host) {
      item.host = options.host;
      if (options.dir) { item.dir = options.dir; }
      var used = entry.list.filter(function (other) { return other.host === options.host; }).length;
      item.name = shortHost(options.host) + (used ? ' ' + (used + 1) : '');
    }
    entry.list.push(item);
    entry.active = id;
    saveTerms();
    save();
    showProject(shownProject);
    var inst = activeInstance();
    if (inst && !mobile.matches) { setTimeout(function () { inst.xterm.focus(); }, 50); }
    return inst;
  }

  function shortHost(host) { return host.length > 22 ? host.slice(0, 21) + '…' : host; }

  // 在当前项目里开一个连到服务器的终端；左边文件目录里远程文件夹上的按钮也用它
  function openSsh(host, dir) {
    if (!HOST.test(host)) { ui.toast('服务器写 ~/.ssh/config 里的别名或 user@host'); return; }
    show('terminal');
    startTerminal().then(function () { newTerminal({ host: host, dir: dir }); });
  }

  // “+”旁边的菜单：本地终端、这个项目的远程文件夹、~/.ssh/config 里的主机、自己填一个
  var termMenu = null;
  function closeTermMenu() {
    if (!termMenu) { return; }
    termMenu.close();
    termMenu = null;
  }
  function toggleTermMenu(anchor) {
    if (termMenu) { closeTermMenu(); return; }
    var data = null;
    var input = el('input', { class: 'ls2-host', placeholder: 'user@host', 'aria-label': '服务器地址', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
    var form = el('form', { class: 'ls2-host-form' }, [input, el('button', { type: 'submit', class: 'ls2-text-btn', text: '连接' })]);
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var host = input.value.trim().replace(/^ssh\s+/, '');
      if (!HOST.test(host)) { ui.toast('服务器写 ~/.ssh/config 里的别名或 user@host'); return; }
      closeTermMenu();
      openSsh(host);
    });
    function row(icon, label, sub, action) {
      return el('button', { type: 'button', class: 'ls2-menu-row', role: 'menuitem', onclick: function () { closeTermMenu(); action(); } }, [
        svg(icon, 15), el('span', { class: 'ls2-menu-text' }, [el('span', { text: label }), sub ? el('span', { class: 'ls2-menu-sub', text: sub }) : null]),
      ]);
    }
    function rows() {
      var list = [row('terminal', '本地终端', null, function () { newTerminal(); })];
      if (data && data.remotes.length) {
        list.push(el('div', { class: 'ls2-menu-head', text: '这个项目的远程文件夹' }));
        data.remotes.forEach(function (item) { list.push(row('server', item.host, item.path, function () { openSsh(item.host, item.path); })); });
      }
      if (data && data.hosts.length) {
        list.push(el('div', { class: 'ls2-menu-head', text: '~/.ssh/config 里的服务器' }));
        data.hosts.forEach(function (host) { list.push(row('server', host, null, function () { openSsh(host); })); });
      }
      if (!data) { list.push(el('div', { class: 'ls2-menu-head', text: '正在读服务器列表…' })); }
      list.push(el('div', { class: 'ls2-menu-head', text: '别的服务器' }), form);
      return list;
    }
    if (ui.isMobile()) {
      termMenu = ui.openSheet({ title: '新开终端', render: function () { return el('div', { class: 'ls2-menu-sheet' }, rows()); }, onClose: function () { termMenu = null; } });
    } else {
      var box = el('div', { class: 'ls2-menu', role: 'menu' }, rows());
      var outside = function (event) { if (!box.contains(event.target) && !anchor.contains(event.target)) { closeTermMenu(); } };
      var onKey = function (event) { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeTermMenu(); } };
      root.appendChild(box);
      var at = anchor.getBoundingClientRect();
      var frame = root.getBoundingClientRect();
      box.style.top = Math.round(at.bottom - frame.top + 6) + 'px';
      box.style.left = Math.round(Math.max(8, Math.min(at.left - frame.left, frame.width - box.offsetWidth - 8))) + 'px';
      document.addEventListener('pointerdown', outside, true);
      document.addEventListener('keydown', onKey, true);
      termMenu = {
        close: function () { box.remove(); document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', onKey, true); },
        refresh: function () { var typing = document.activeElement === input; box.replaceChildren.apply(box, rows()); if (typing) { input.focus(); } },
      };
    }
    var opened = termMenu;
    var project = ui.currentProject();
    ui.api('/__local/remotes?projectId=' + encodeURIComponent((project && project.projectId) || '')).then(function (result) {
      data = { remotes: (result.ok && result.body && result.body.remotes) || [], hosts: (result.ok && result.body && result.body.hosts) || [] };
      if (termMenu === opened) { opened.refresh(); }
    });
  }

  function focusActive() {
    var inst = activeInstance();
    if (inst && !mobile.matches) { inst.xterm.focus(); }
  }

  function switchTerminal(id) {
    var entry = projectTerms(shownProject);
    entry.active = id;
    saveTerms();
    save();
    showProject(shownProject);
    var inst = activeInstance();
    if (inst && !mobile.matches) { inst.xterm.focus(); }
  }

  // 关掉：让 launcher 结束这个 shell（不然它会在后台留 30 分钟），从列表里去掉
  function closeTerminal(id) {
    var projectPath = shownProject;
    var entry = projectTerms(projectPath);
    var index = entry.list.findIndex(function (item) { return item.id === id; });
    if (index < 0) { return; }
    entry.list.splice(index, 1);
    if (entry.active === id) { entry.active = (entry.list[index] || entry.list[index - 1] || {}).id || null; }
    saveTerms();
    var inst = instanceOf(projectPath, id);
    if (inst) {
      live.delete(projectPath + '\n' + id);
      var ws = inst.ws;
      inst.ws = null;
      try { if (ws) { ws.close(); } } catch (e) { /* 已经关了 */ }
      inst.xterm.dispose();
      inst.box.remove();
    }
    ui.send('POST', '/__local/side-shell/close', { projectPath: projectPath, id: id });
    showProject(projectPath);
  }

  function renameTerminal(id, chip) {
    var entry = projectTerms(shownProject);
    var item = entry.list.find(function (one) { return one.id === id; });
    if (!item) { return; }
    var input = el('input', { class: 'ls2-rename', value: item.name, maxlength: '24' });
    var done = false;
    function finish(save) {
      if (done) { return; }
      done = true;
      if (save && input.value.trim()) { item.name = input.value.trim(); saveTerms(); }
      input.remove(); // 先拿掉，renderTermBar 看到改名框还在会跳过
      renderTermBar();
      focusActive();
    }
    input.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') { event.preventDefault(); finish(true); }
      if (event.key === 'Escape') { event.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', function () { finish(true); });
    chip.replaceChildren(input);
    input.focus();
    input.select();
  }

  // 手机上点不到悬停的、也想不到要双击改名：正看着的那个终端后面是一个 ⋯
  function chipActions(item) {
    return [
      { icon: 'pencil', label: '改名', action: function () {
        var chip = Array.prototype.find.call(parts.termBar.querySelectorAll('.ls2-chip'), function (node) { return node.dataset.id === item.id; });
        if (chip) { renameTerminal(item.id, chip); }
      } },
      { icon: 'refresh', label: item.host ? '断开，重新连接' : '结束它，重新开一个', danger: item.host ? '再点一次重新连接' : '再点一次重开', action: function () {
        var inst = instanceOf(shownProject, item.id);
        if (inst) { connectInstance(inst, true); }
      } },
      { icon: 'close', label: '关掉这个终端', sub: '里面正在运行的程序会结束', danger: '再点一次关掉', action: function () { closeTerminal(item.id); } },
    ];
  }

  function renderTermBar() {
    if (!parts.termBar || !shownProject) { return; }
    if (parts.termBar.querySelector('.ls2-rename')) { return; } // 正在改名
    var entry = projectTerms(shownProject);
    var active = activeInstance();
    var tap = ui.noHover();
    var chips = entry.list.map(function (item) {
      var inst = instanceOf(shownProject, item.id);
      var state = inst && inst.exited ? (item.host ? '已断开' : '已结束') : inst && !inst.ready ? '连接中' : '';
      var chip = el('div', { class: 'ls2-chip' + (item.id === entry.active ? ' active' : ''), 'data-id': item.id, title: (item.host ? 'ssh ' + item.host + (item.dir ? '\n' + item.dir : '') + '\n' : '') + '双击改名' }, [
        el('button', { type: 'button', class: 'ls2-chip-name', onclick: function (event) {
          // 单击切换、双击改名。第一下点击会重画这一排，第二下落在新画的按钮上，所以按点击次数判断而不用 dblclick
          if (event.detail >= 2) { renameTerminal(item.id, chip); } else if (item.id !== entry.active) { switchTerminal(item.id); } else { focusActive(); }
        } }, [
          item.host ? svg('server', 13) : null,
          el('span', { text: item.name }),
          state ? el('span', { class: 'ls2-chip-state', text: state }) : null,
        ]),
        tap ? (item.id === entry.active ? ui.moreButton(item.name, function () { return chipActions(item); }, 'ls2-chip-more') : null)
        : el('button', { type: 'button', class: 'ls2-chip-close', title: '关掉这个终端', 'aria-label': '关掉 ' + item.name, onclick: function () { closeTerminal(item.id); } }, [svg('close', 12)]),
      ]);
      return chip;
    });
    parts.termBar.replaceChildren.apply(parts.termBar, [
      el('div', { class: 'ls2-chips' }, chips.concat([
        el('button', { type: 'button', class: 'ls2-icon ls2-small', title: '新开一个终端', 'aria-label': '新开一个终端', onclick: function () { newTerminal(); } }, [svg('plus', 15)]),
        el('button', { type: 'button', class: 'ls2-icon ls2-small ls2-more', title: '连接服务器（SSH）', 'aria-label': '连接服务器', 'aria-haspopup': 'menu', onclick: function (event) { toggleTermMenu(event.currentTarget); } }, [svg('server', 15)]),
      ])),
      active && !tap ? el('button', { type: 'button', class: 'ls2-icon ls2-small', title: (termItem(shownProject, active.id) || {}).host ? '断开，重新连接' : '结束这个终端，重新开一个', 'aria-label': '重开', onclick: function () { connectInstance(active, true); } }, [svg('refresh', 14)]) : null,
    ].filter(Boolean)); // replaceChildren 会把 null 当成文字“null”
  }

  // 手机键盘上没有的键：Esc、Tab、Ctrl（按一下，下一个字母变成 Ctrl+字母）、方向键和几个常用符号
  var ctrlArmed = false;
  var KEYS = [
    { label: 'Esc', data: '\x1b' }, { label: 'Tab', data: '\t' }, { label: 'Ctrl', ctrl: true },
    { label: '↑', arrow: 'A' }, { label: '↓', arrow: 'B' }, { label: '←', arrow: 'D' }, { label: '→', arrow: 'C' },
    { label: '|', data: '|' }, { label: '~', data: '~' }, { label: '/', data: '/' }, { label: '-', data: '-' },
  ];
  function withCtrl(data) {
    if (!ctrlArmed || data.length !== 1) { return data; }
    setCtrl(false);
    var code = data.toUpperCase().charCodeAt(0);
    return code >= 64 && code <= 95 ? String.fromCharCode(code - 64) : data;
  }
  function setCtrl(on) {
    ctrlArmed = on;
    if (parts.ctrlKey) { parts.ctrlKey.classList.toggle('on', on); }
  }
  function keyRow() {
    var row = el('div', { class: 'ls2-keys' });
    KEYS.forEach(function (key) {
      var button = el('button', { type: 'button', class: 'ls2-key', text: key.label, 'aria-label': key.label === 'Ctrl' ? 'Ctrl（再按一个字母）' : key.label });
      if (key.ctrl) { parts.ctrlKey = button; }
      // 用 pointerdown 并阻止默认：点这些键时终端不失去焦点，手机键盘不收起来
      button.addEventListener('pointerdown', function (event) { event.preventDefault(); });
      button.addEventListener('click', function () {
        var inst = activeInstance();
        if (!inst) { return; }
        if (key.ctrl) { setCtrl(!ctrlArmed); return; }
        var data = key.arrow ? (inst.xterm.modes && inst.xterm.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[') + key.arrow : key.data;
        sendInput(inst, withCtrl(data));
      });
      row.appendChild(button);
    });
    return row;
  }

  // 阅读视图里 ! 开头的命令：在当前项目正看着的那个终端里运行（一个都没有就新开），先清掉输入行上没打完的字
  function run(command) {
    var text = String(command || '').trim();
    if (!text) { return; }
    show('terminal');
    startTerminal().then(function (inst) {
      // 正看着的是远程终端：! 命令是给本机的，换到本地终端去运行
      var item = inst && termItem(inst.projectPath, inst.id);
      if (item && item.host) {
        var local = projectTerms(shownProject).list.find(function (one) { return !one.host; });
        if (local) { switchTerminal(local.id); inst = activeInstance(); } else { inst = null; }
      }
      inst = inst || newTerminal();
      if (!inst) { return; }
      sendInput(inst, '\x15' + text + '\r');
      if (!mobile.matches) { inst.xterm.focus(); }
    });
  }

  // Claude 让你运行的命令（suggest_command）：开一个新终端，填好，不按回车
  function suggest(command) {
    show('terminal');
    startTerminal().then(function () {
      var inst = newTerminal({ name: 'Claude 建议' });
      if (!inst) { return; }
      var started = Date.now();
      // 等提示符出来再填，免得夹在 shell 的启动输出里
      (function type() {
        if ((!inst.ready || Date.now() - started < 900) && Date.now() - started < 8000) { setTimeout(type, 100); return; }
        sendInput(inst, command);
        if (!mobile.matches) { inst.xterm.focus(); }
      })();
    });
  }

  // ---------- 样式 ----------
  var style = document.createElement('style');
  style.textContent = [
    '.ls2-menu { position: absolute; z-index: 5; width: 280px; max-height: min(440px, 70%); overflow-y: auto; padding: 5px; border: 1px solid var(--lr-line); border-radius: 12px; background: var(--lr-card); box-shadow: 0 10px 34px rgb(0 0 0 / .24); }',
    '.ls2-menu-row { display: flex; align-items: center; gap: 9px; width: 100%; padding: 7px 9px; border: 0; border-radius: 8px; background: transparent; color: inherit; font: inherit; font-size: 13px; text-align: left; cursor: pointer; }',
    '.ls2-menu-row:hover, .ls2-menu-row:focus-visible { background: color-mix(in srgb, currentColor 8%, transparent); }',
    '.ls2-menu-row svg { flex: none; opacity: .7; }',
    '.ls2-menu-text { min-width: 0; display: flex; flex-direction: column; } .ls2-menu-text > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '.ls2-menu-sub, .ls2-menu-head { font-size: 11.5px; opacity: .6; }',
    '.ls2-menu-head { padding: 9px 9px 3px; }',
    '.ls2-host-form { display: flex; gap: 6px; padding: 3px 6px 6px; }',
    '.ls2-host { flex: 1; min-width: 0; height: 30px; padding: 0 9px; border: 1px solid color-mix(in srgb, currentColor 18%, transparent); border-radius: 8px; background: transparent; color: inherit; font: inherit; font-size: 13px; }',
    '.ls2-host-form .ls2-text-btn { flex: none; border: 0; border-radius: 8px; padding: 0 12px; background: #d97757; color: #fff; font: inherit; font-size: 13px; cursor: pointer; }',
    '.ls2-menu-sheet .ls2-menu-row { padding: 12px 10px; font-size: 15px; } .ls2-menu-sheet .ls2-host { height: 42px; font-size: 16px; }',
    '.ls2-empty-actions { display: flex; gap: 8px; }',
    '.ls2-kind { position: relative; flex: none; display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; border-radius: 9px; }',
    '.ls2-agent .ls2-kind { background: color-mix(in srgb, #d97757 16%, transparent); color: #d97757; }',
    '.ls2-command .ls2-kind { background: color-mix(in srgb, #5b8fc9 18%, transparent); color: #5b8fc9; }',
    '#local-side .ls2-read { margin-left: auto; padding: 3px 9px; border: 0; border-radius: 7px; background: var(--lr-code); color: var(--lr-fg); font: inherit; font-size: 12px; font-weight: 400; cursor: pointer; }',
    '#local-side .ls2-read:hover { color: var(--lr-accent); }',
    '@media (max-width: 767px) { #local-side .ls2-read { padding: 7px 12px; font-size: 13px; } }',
    '.ls2-news { flex: none; width: 8px; height: 8px; border-radius: 50%; background: #f08a4b; }',
    '.ls2-kind .ls2-news { position: absolute; top: -2px; right: -2px; width: 9px; height: 9px; border: 2px solid var(--lr-bg); box-sizing: content-box; }',
    '.ls2-code { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--lr-muted); font: 11.5px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }',
    '#local-side .lr-task-group { display: flex; align-items: baseline; gap: 8px; margin-top: 10px; color: var(--lr-fg); font-size: 13px; font-weight: 600; }',
    '#local-side .lr-task-group:first-child { margin-top: 0; }',
    '.ls2-count { color: var(--lr-muted); font-size: 12px; font-weight: 400; }',
    '.ls2-filter { display: flex; gap: 2px; padding: 3px; border-radius: 10px; background: var(--lr-code); }',
    '.ls2-filter button { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 6px 8px; border: 0; border-radius: 8px; background: transparent; color: var(--lr-muted); font: inherit; font-size: 13px; cursor: pointer; }',
    '.ls2-filter button.active { background: var(--lr-card); color: var(--lr-fg); box-shadow: 0 1px 3px rgb(0 0 0 / .14); }',
    '@media (max-width: 767px) { .ls2-filter button { padding: 10px 8px; font-size: 14px; } }',
    ':root { --local-side-w: 400px; }',
    'html.local-side-docked ' + WORKSPACE + ' { right: var(--local-side-w) !important; }',
    'html.local-side-dragging, html.local-side-dragging * { cursor: col-resize !important; user-select: none !important; }',
    '#local-side { position: fixed; top: var(--local-tabs-h, 0px); right: 0; bottom: 0; width: var(--local-side-w); z-index: 41; display: none;',
    '  flex-direction: column; background: var(--lr-bg); color: var(--lr-fg); border-left: 1px solid var(--lr-line);',
    '  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; font-size: 14px; }',
    'html.local-side-shown #local-side { display: flex; }',
    '#local-side-backdrop { display: none; }',
    '#local-side .ls2-keys { display: none; }',
    // 手机：从右边滑出的抽屉（和左边的会话列表对称），左滑打开、右滑或点旁边关掉；键盘弹出时底边跟着键盘
    '@media (max-width: 767px) {',
    '  #local-side { left: auto; right: 0; width: min(92vw, 460px); z-index: 60; bottom: var(--keyboard-height, 0px);',
    '    box-shadow: -8px 0 32px rgb(0 0 0 / .28); padding-bottom: env(safe-area-inset-bottom, 0px); animation: ls2-in .22s cubic-bezier(.2,.8,.2,1); }',
    '  #local-side .ls2-grip { display: none; }',
    '  #local-side .ls2-head { padding: 6px 8px 6px 10px; }',
    '  #local-side .ls2-tab { height: 36px; font-size: 14px; padding: 0 14px; }',
    '  #local-side .ls2-icon { width: 38px; height: 38px; }',
    '  #local-side .ls2-icon.ls2-small { width: 34px; height: 34px; }',
    '  #local-side .ls2-chip-name { height: 32px; font-size: 13.5px; }',
    '  #local-side .ls2-chip-close { width: 30px; height: 30px; opacity: 1; }',
    '  html.local-side-shown #local-side-backdrop { display: block; position: fixed; inset: var(--local-tabs-h, 0px) 0 0 0; z-index: 59; background: rgb(0 0 0 / .35); }',
    '}',
    '@keyframes ls2-in { from { transform: translateX(100%); } to { transform: none; } }',
    '@media (pointer: coarse) {',
    '  #local-side .ls2-keys { display: flex; flex: none; gap: 6px; padding: 6px 8px; overflow-x: auto; scrollbar-width: none; border-top: 1px solid var(--lr-line); background: var(--lr-bg); }',
    '  #local-side .ls2-keys::-webkit-scrollbar { display: none; }',
    '  #local-side .ls2-key { flex: none; min-width: 42px; height: 36px; padding: 0 10px; border: 1px solid var(--lr-line); border-radius: 8px;',
    '    background: var(--lr-card); color: var(--lr-fg); font: 500 14px/1 Menlo, monospace; touch-action: manipulation; }',
    '  #local-side .ls2-key:active, #local-side .ls2-key.on { background: var(--lr-accent); color: var(--lr-accent-fg); border-color: transparent; }',
    '}',
    '#local-side .ls2-grip { position: absolute; left: -3px; top: 0; bottom: 0; width: 6px; cursor: col-resize; z-index: 2; }',
    '#local-side .ls2-grip:hover { background: color-mix(in srgb, var(--lr-accent) 40%, transparent); }',
    '#local-side .ls2-head { flex: none; display: flex; align-items: center; gap: 6px; padding: 8px 8px 8px 10px; border-bottom: 1px solid var(--lr-line); }',
    '#local-side .ls2-tabs { flex: 1; display: flex; gap: 4px; }',
    '#local-side .ls2-tab { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 12px; border-radius: 8px; border: 0;',
    '  background: transparent; color: var(--lr-muted); font: inherit; font-size: 13px; cursor: pointer; }',
    '#local-side .ls2-tab:hover { color: var(--lr-fg); }',
    '#local-side .ls2-tab.active { background: var(--lr-card); color: var(--lr-fg); box-shadow: 0 0 0 1px var(--lr-line); }',
    '#local-side .ls2-icon { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; border: 0; border-radius: 8px;',
    '  background: transparent; color: var(--lr-muted); cursor: pointer; flex: none; }',
    '#local-side .ls2-icon:hover { color: var(--lr-fg); background: var(--lr-card); }',
    '#local-side .ls2-pane { flex: 1; min-height: 0; display: flex; flex-direction: column; }',
    '#local-side .ls2-pane[hidden] { display: none; }',
    '#local-side .lr-task-body { flex: 1; min-height: 0; overflow-y: auto; padding: 12px 12px 24px; display: flex; flex-direction: column; gap: 10px; }',
    '#local-side .ls2-empty, #local-side .ls2-muted { color: var(--lr-muted); font-size: 13px; }',
    '#local-side .ls2-empty { padding: 24px 4px; text-align: center; }',
    '#local-side .ls2-pad { padding: 16px; }',
    '#local-side .ls2-detail-head { display: flex; align-items: center; gap: 6px; margin: -4px 0 0 -6px; }',
    '#local-side .ls2-detail-title { flex: 1; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '#local-side .lr-task-transcript { font-size: 14px; }',
    '#local-side .ls2-term-bar { flex: none; display: flex; align-items: center; gap: 6px; padding: 5px 8px; font-size: 12px; color: var(--lr-muted); border-bottom: 1px solid var(--lr-line); }',
    '#local-side .ls2-term-where { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '#local-side .ls2-text-btn { display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--lr-line); background: transparent; color: var(--lr-fg);',
    '  border-radius: 999px; padding: 2px 10px; font: inherit; font-size: 12px; cursor: pointer; }',
    '#local-side .ls2-term-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }',
    '#local-side .ls2-term-box { flex: 1; min-height: 0; padding: 6px 0 0 8px; background: var(--ls2-term-bg, #ffffff); }',
    '#local-side .ls2-term-box[hidden] { display: none; }',
    '#local-side .ls2-term-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; }',
    '#local-side .ls2-chips { flex: 1; min-width: 0; display: flex; align-items: center; gap: 4px; overflow-x: auto; scrollbar-width: none; }',
    '#local-side .ls2-chip { flex: none; display: inline-flex; align-items: center; border-radius: 7px; color: var(--lr-muted); }',
    '#local-side .ls2-chip.active { background: var(--lr-card); color: var(--lr-fg); box-shadow: 0 0 0 1px var(--lr-line); }',
    '#local-side .ls2-chip-name { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 4px 0 10px; border: 0; background: none; color: inherit; font: inherit; font-size: 12.5px; cursor: pointer; }',
    '#local-side .ls2-chip-state { font-size: 11px; color: var(--lr-muted); }',
    '#local-side .ls2-chip-close { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; margin-right: 2px; border: 0; border-radius: 5px;',
    '  background: none; color: var(--lr-muted); cursor: pointer; opacity: .6; }',
    '#local-side .ls2-chip:hover .ls2-chip-close, #local-side .ls2-chip.active .ls2-chip-close { opacity: 1; }',
    '#local-side .ls2-chip-more { width: 30px; color: inherit; }',
    '#local-side .ls2-chip:not(.active) .ls2-chip-name:last-child { padding-right: 10px; }',
    '#local-side .ls2-chip-close:hover { background: var(--lr-line); color: var(--lr-fg); }',
    '#local-side .ls2-icon.ls2-small { width: 26px; height: 26px; }',
    '#local-side .ls2-rename { width: 110px; height: 24px; margin: 0 4px; padding: 0 6px; border: 1px solid var(--lr-accent); border-radius: 5px; background: var(--lr-bg); color: var(--lr-fg); font: inherit; font-size: 12.5px; }',
    '#local-side.lr-dark .ls2-term-box { --ls2-term-bg: #1f1e1d; }',
    '#local-side .ls2-term-box .xterm { height: 100%; }',
    '#local-tabs .lt-side { position: relative; min-width: 36px; height: 34px; display: inline-flex; align-items: center; justify-content: center;',
    '  border: 0; background: transparent; color: inherit; border-radius: 8px; }',
    '#local-tabs .lt-side.active { background: hsl(var(--accent, 0 0% 50%) / .6); }',
    '#local-tabs .lt-side[hidden] { display: none; }',
    '#local-tabs .lt-side-dot { position: absolute; top: 6px; right: 6px; width: 7px; height: 7px; border-radius: 50%; background: #d97757; }',
    '#local-tabs .lt-side-dot[hidden] { display: none; }',
    '@media (pointer: coarse) { #local-tabs .lt-side { min-width: 40px; height: 38px; } }',
  ].join('\n');
  document.head.appendChild(style);

  L.side = {
    open: show,
    close: function () { setOpen(false); },
    tasks: function () { return state.tasks; },
    tasksFor: function () { return state.tasksFor; },
    run: run,
    // 手机上左滑打开（workspace-ui.js 的手势）：停在上次看的那一页
    openLast: function () { if (context()) { show(state.tab); return true; } return false; },
    sync: sync,
    ssh: openSsh,
    suggest: suggest,
    // 输入框上面那一条：点一下打开任务列表，再点一下收起
    toggleTasks: function () { if (state.open && state.tab === 'tasks') { setOpen(false); } else { show('tasks', null); } },
    runningTasks: function () { return state.tasks.some(function (task) { return task.status === 'running'; }); },
    toggleTodos: function () { if (state.open && state.tab === 'todos') { setOpen(false); } else { show('todos'); } },
    showingTodos: function () { return state.open && state.tab === 'todos'; },
    changed: function () { notifyTasks(); sync(); },
    showingTasks: function () { return state.open && state.tab === 'tasks'; },
    isOpen: function () { return document.documentElement.classList.contains('local-side-shown'); },
  };

  setInterval(sync, 500);
  setInterval(function () {
    // 有任务在跑、或者正看着列表时勤一点；读一次服务器只要几毫秒
    var running = state.tasks.some(function (task) { return task.status === 'running'; });
    if (Date.now() - state.tasksAt > (running || (state.open && state.tab === 'tasks') ? 1500 : 3500)) { pollTasks(); }
  }, 500);
  window.addEventListener('local-tab-changed', sync);
  mobile.addEventListener('change', function () { sync(); relayout(); });
  sync();
  pollTasks();
})();
