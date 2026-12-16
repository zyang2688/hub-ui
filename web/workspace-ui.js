// 由 launcher.mjs 注入（defer），在 ui.js 之后、页面解析完时执行。负责：
//   - 顶部标签栏：一个项目一个标签，里面是这个项目正在运行的会话（每个会话是服务器上一个运行 Claude 的终端，见 tabs.mjs）。
//   - 主页：原来侧栏的功能（项目、会话、收藏、重命名、归档、新建项目、设置）都搬到这里。
//   - 标签页左侧：原来的侧栏换成两个视图，“会话”列出并切换项目里的会话，“文件”是项目的文件目录。
//   - 工作区只保留 Shell 和 Source Control 两个标签页。
// 和主程序打交道的公共函数在 ui.js 的 window.__cloudcliLocal 里。
(function () {
  'use strict';

  var L = window.__cloudcliLocal;
  if (!L) { return; }

  // 网页是不是在这台 Mac 上打开的：launcher 按连接来源判断（见 client-address.mjs），老 launcher 没有就看地址。
  var IS_LOCAL = typeof window.__cloudcliOnThisMac === 'boolean' ? window.__cloudcliOnThisMac
    : window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  var mobileQuery = window.matchMedia('(max-width: 767px)');
  var WORKSPACE = '.fixed.inset-0.flex.bg-background'; // CloudCLI 整个工作区的根元素

  function isMobile() { return mobileQuery.matches; }
  // 鼠标悬停才出现的按钮在手机、平板上点不到：收进一个 ⋯，点开是底部菜单（moreButton）
  var noHoverQuery = window.matchMedia('(hover: none)');
  function noHover() { return mobileQuery.matches || noHoverQuery.matches; }

  // ================= 通用 =================

  function authToken() {
    try { return localStorage.getItem('auth-token') || ''; } catch (e) { return ''; }
  }

  function pref(name, fallback) {
    try {
      var value = localStorage.getItem(name);
      return value == null ? fallback : JSON.parse(value);
    } catch (e) { return fallback; }
  }

  function savePref(name, value) {
    try { localStorage.setItem(name, JSON.stringify(value)); } catch (e) { /* 只是记不住 */ }
  }

  // 返回 { ok, status, body }；连不上时 status 为 0。
  function api(path, options) {
    options = options || {};
    var headers = Object.assign({ authorization: 'Bearer ' + authToken() }, options.headers || {});
    return fetch(path, Object.assign({}, options, { headers: headers, cache: 'no-store' }))
      .then(function (response) {
        return response.json().catch(function () { return null; }).then(function (body) {
          return { ok: response.ok, status: response.status, body: body };
        });
      })
      .catch(function () { return { ok: false, status: 0, body: null }; });
  }

  function send(method, path, payload) {
    var options = { method: method };
    if (payload !== undefined) {
      options.headers = { 'content-type': 'application/json' };
      options.body = JSON.stringify(payload);
    }
    return api(path, options);
  }

  // 后端有的接口包一层 { success, data }，有的直接返回数据。
  function unwrap(body) {
    return body && typeof body === 'object' && 'data' in body && 'success' in body ? body.data : body;
  }

  function errorText(result, fallback) {
    var body = result.body || {};
    var error = body.error;
    if (error && typeof error === 'object') { error = error.message; }
    return error || body.message || (result.status === 0 ? '连不上本地服务' : fallback);
  }

  var enc = encodeURIComponent;

  // 图标取自 lucide（MIT），只用几个，直接内联。
  var ICONS = {
    home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    panel: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
    history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    branch: '<path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
    chevron: '<path d="m9 18 6-6-6-6"/>',
    folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
    reveal: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    star: '<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    play: '<polygon points="6 3 20 12 6 21 6 3"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    server: '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>',
    terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/>',
    pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>',
    eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
    clip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
    camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
    image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
    launch: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="M10 4v4"/><path d="M2 8h20"/><path d="M6 4v4"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 20h16"/>',
    archive: '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
    back: '<path d="m15 18-6-6 6-6"/>',
    more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    up: '<path d="m18 15-6-6-6 6"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    settings: '<path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
  };

  function icon(name, extraClass) {
    var span = document.createElement('span');
    span.className = 'l-icon' + (extraClass ? ' ' + extraClass : '');
    span.setAttribute('aria-hidden', 'true');
    // 图标是上面写死的常量，不含外部内容
    span.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
      + 'stroke-linecap="round" stroke-linejoin="round">' + ICONS[name] + '</svg>';
    return span;
  }

  // 用 DOM 接口拼元素，标题、文件名等一律走 textContent，不会被当成 HTML。
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (name) {
      var value = attrs[name];
      if (value == null || value === false) { return; }
      if (name === 'text') { node.textContent = value; }
      else if (name.indexOf('on') === 0) { node.addEventListener(name.slice(2), value); }
      else { node.setAttribute(name, value === true ? '' : value); }
    });
    (children || []).forEach(function (child) {
      if (child == null || child === false) { return; }
      node.append(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return node;
  }

  // 按钮：opts = { icon, cls, title, onclick }；label 为空就是只有图标的按钮。
  function btn(label, opts) {
    opts = opts || {};
    return el('button', {
      type: 'button', class: 'l-btn' + (opts.cls ? ' ' + opts.cls : '') + (label ? '' : ' icon-only'),
      title: opts.title || label || null, 'aria-label': label ? null : opts.title,
      onclick: function (event) { event.stopPropagation(); opts.onclick(event); },
    }, [opts.icon ? icon(opts.icon) : null, label ? el('span', { text: label }) : null]);
  }

  // 会丢东西的操作点两次：第一次按钮变红显示 prompt，3 秒内再点才执行。
  function confirmFirst(button, prompt, action) {
    if (!button.classList.contains('confirm')) {
      var idle = button.innerHTML; // 按钮里是自己拼的图标和文字
      button.classList.add('confirm');
      button.textContent = prompt;
      setTimeout(function () {
        if (button.isConnected && button.classList.contains('confirm')) {
          button.classList.remove('confirm');
          button.innerHTML = idle;
        }
      }, 3000);
      return;
    }
    button.classList.remove('confirm');
    action();
  }

  function dangerBtn(label, prompt, opts, action) {
    var button = btn(label, Object.assign({}, opts, {
      cls: ((opts && opts.cls) || '') + ' danger',
      onclick: function () { confirmFirst(button, prompt, action); },
    }));
    return button;
  }

  function toast(text) {
    var node = document.getElementById('local-toast');
    if (!node) {
      node = el('div', { id: 'local-toast', role: 'status' });
      document.body.appendChild(node);
    }
    node.textContent = text;
    node.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { node.classList.remove('show'); }, 3000);
  }

  function agoTime(ms) {
    return ago(new Date(ms).toISOString());
  }

  function ago(value) {
    var time = Date.parse(value || '');
    if (isNaN(time)) { return ''; }
    var seconds = (Date.now() - time) / 1000;
    if (seconds < 60) { return '刚刚'; }
    if (seconds < 3600) { return Math.floor(seconds / 60) + ' 分钟前'; }
    if (seconds < 86400) { return Math.floor(seconds / 3600) + ' 小时前'; }
    if (seconds < 86400 * 30) { return Math.floor(seconds / 86400) + ' 天前'; }
    var date = new Date(time);
    return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
  }

  function shortPath(value) {
    return String(value || '').replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
  }

  function matches(query, values) {
    if (!query) { return true; }
    return values.some(function (value) { return String(value || '').toLowerCase().indexOf(query) !== -1; });
  }

  // 等条件成立再做下一步；最多等 4 秒。then 收到条件的返回值。
  function whenReady(check, then) {
    var tries = 0;
    (function loop() {
      var value = check();
      if (value) { then(value); return; }
      tries += 1;
      if (tries < 40) { setTimeout(loop, 100); }
    })();
  }

  function sessionTitle(session) {
    var title = session && (session.summary || session.title || session.name || session.sessionTitle);
    return (typeof title === 'string' && title.trim()) || '未命名会话';
  }

  // ================= 和主程序打交道 =================

  // 找组件树里名为 name 的回调；also 是同一组 props 里必须还有的另一个属性名，用来认准组件。
  function appCallback(name, also) {
    return L.findInReact(function (props) {
      return typeof props[name] === 'function' && (!also || also in props) ? props[name] : null;
    });
  }

  // 工作区当前的标签页（shell / git / chat …），以 React 里的状态为准，读不到再看 localStorage。
  function workspaceTab() {
    return L.findInReact(function (props) {
      return typeof props.setActiveTab === 'function' && typeof props.activeTab === 'string' ? props.activeTab : null;
    }) || L.activeTab();
  }

  function selectedSessionId() {
    return L.findInReact(function (props) {
      return Object.prototype.hasOwnProperty.call(props, 'selectedSession') && props.selectedSession && props.selectedSession.id
        ? String(props.selectedSession.id) : null;
    });
  }

  // 同一轮里多处要用当前项目，组件树只走一遍。
  var projectCache = { at: 0, project: null };
  function currentProject() {
    if (Date.now() - projectCache.at > 200) {
      projectCache = { at: Date.now(), project: L.selectedProject() };
    }
    return projectCache.project;
  }

  function appProject(projectId) {
    return L.findInReact(function (props) {
      return Array.isArray(props.projects)
        ? props.projects.find(function (item) { return item && item.projectId === projectId; }) : null;
    });
  }

  // 改了项目或会话后，让主程序也重新读一遍列表（标题等会跟着变）。
  function refreshApp() {
    var refresh = appCallback('onRefresh', 'onShowSettings');
    if (refresh) {
      try { refresh(); } catch (e) { /* 下次自动同步时也会更新 */ }
    }
  }

  function openSettings() {
    var show = appCallback('onShowSettings');
    if (show) { show(); } else { toast('没找到设置入口，刷新页面后再试'); }
  }

  // 新建项目的向导挂在原来的侧栏里（侧栏只是被藏起来，还在）。侧栏收成图标条时先展开它。
  // 向导里另外加一个“分类”下拉框；向导关掉后多出来的那个项目就是新建的：放进选的分类，再在里面开一个新对话。
  function createProject() {
    var create = appCallback('onCreateProject');
    if (create) { create(); watchWizard(); return; }
    var expand = appCallback('onExpand', 'onShowVersionModal');
    if (!expand) { toast('没找到新建项目入口，刷新页面后再试'); return; }
    expand();
    whenReady(function () { return appCallback('onCreateProject'); }, function (fn) { fn(); watchWizard(); });
  }

  var NEW_GROUP = '__new';
  var wizard = null; // 正在看着的向导：{ before: { 项目路径: true }, groupId, newName, seen, tries, timer }

  function projectList() {
    return api('/api/projects?skipSync=1&sessionsLimit=1').then(function (result) {
      if (!result.ok) { return null; }
      var list = unwrap(result.body);
      return Array.isArray(list) ? list : (list && list.projects) || [];
    });
  }

  function pathSet(list) {
    var set = {};
    (list || []).forEach(function (project) { set[project.fullPath] = true; });
    return set;
  }

  // 向导组件（props 只有 onClose、onProjectCreated）渲染出来的最外层元素；没打开时是 null。
  function wizardRoot() {
    var node = null;
    L.walkReact(function (fiber) {
      var props = fiber.memoizedProps;
      if (!props || typeof props !== 'object' || typeof props.onProjectCreated !== 'function'
        || typeof props.onClose !== 'function' || 'showNewProject' in props || 'projects' in props) { return false; }
      for (var child = fiber.child; child; child = child.child) {
        if (child.stateNode instanceof Element) { node = child.stateNode; break; }
      }
      return true;
    });
    return node && node.isConnected ? node : null;
  }

  function watchWizard() {
    if (wizard) { clearInterval(wizard.timer); }
    var filter = currentFilter();
    var state = wizard = {
      before: null, seen: false, tries: 0, newName: '',
      groupId: filter === 'all' || filter === 'starred' || filter === 'none' ? '' : filter,
    };
    projectList().then(function (list) { if (list) { state.before = pathSet(list); } });
    state.timer = setInterval(function () {
      var root = wizardRoot();
      if (root) {
        state.seen = true;
        addWizardGroupPicker(root, state);
        return;
      }
      state.tries += 1;
      if (state.seen || state.tries > 50) {
        clearInterval(state.timer);
        if (wizard === state) { wizard = null; }
        if (state.seen) { afterWizard(state, 0); }
      }
    }, 300);
  }

  // 下拉框放在向导内容和底部按钮之间：这两块向导一直都有，React 不会去动夹在中间的这个元素。
  function addWizardGroupPicker(root, state) {
    var card = root.firstElementChild;
    var footer = card && card.lastElementChild;
    if (!footer || card.querySelector('.lw-group') || !groupsReady()) { return; }
    var name = el('input', {
      class: 'lw-group-name', type: 'text', placeholder: '新分类的名字', maxlength: '60', 'aria-label': '新分类的名字',
      oninput: function () { state.newName = name.value.trim(); },
    });
    name.value = state.newName;
    var select = el('select', {
      class: 'lw-group-select', 'aria-label': '放进哪个分类',
      onchange: function () {
        state.groupId = select.value;
        name.hidden = select.value !== NEW_GROUP;
        if (!name.hidden) { name.focus(); }
      },
    }, [el('option', { value: '', text: '未分类' })].concat(groupList().map(function (group) {
      return el('option', { value: group.id, text: group.name });
    }), [el('option', { value: NEW_GROUP, text: '＋ 新建分类…' })]));
    select.value = state.groupId;
    if (select.value !== state.groupId) { select.value = state.groupId = ''; }
    name.hidden = state.groupId !== NEW_GROUP;
    card.insertBefore(el('div', { class: 'lw-group' }, [
      el('span', { class: 'lw-group-label', text: '分类' }), select, name,
      el('span', { class: 'lw-group-hint', text: '建好后会直接打开一个新对话' }),
    ]), footer);
  }

  // 向导关了：取消的话不会多出项目。新项目写进数据库后向导才关，偶尔列表慢一点，再看一次。
  function afterWizard(state, attempt) {
    projectList().then(function (list) {
      if (!list || !state.before) { return; }
      var created = list.filter(function (project) { return !state.before[project.fullPath]; });
      if (created.length !== 1) {
        if (!created.length && attempt < 1) { setTimeout(function () { afterWizard(state, attempt + 1); }, 1200); }
        return;
      }
      var project = created[0];
      home.projects = list;
      if (state.groupId === NEW_GROUP && state.newName) {
        groupOp({ op: 'create', name: state.newName, paths: [project.fullPath] }, '已新建分类“' + state.newName + '”');
      } else if (state.groupId === NEW_GROUP) {
        toast('没填新分类的名字，项目放在“未分类”');
      } else if (state.groupId) {
        assignPath(project.fullPath, state.groupId);
      }
      newSessionWhenReady(project.projectId);
    });
  }

  // 主程序要重新读一遍项目列表才认得新项目，认得了才能在里面开对话。
  // proposalId：快速对话登记的开场白，见 quickChat。
  function newSessionWhenReady(projectId, proposalId) {
    if (appProject(projectId)) { newSession(projectId, null, proposalId); return; }
    refreshApp();
    var tries = 0;
    (function loop() {
      if (appProject(projectId)) { newSession(projectId, null, proposalId); return; }
      tries += 1;
      if (tries === 30) { refreshApp(); }
      if (tries < 60) { setTimeout(loop, 150); } else { toast('项目已经建好，但主程序还没读到它，刷新页面后再开对话'); }
    })();
  }

  // ----- 快速对话：不用挑项目，在固定的文件夹 ~/claude-chats（项目名“快速对话”）里开一个新对话 -----
  var QUICK_CHAT_DIR = 'claude-chats';
  var QUICK_CHAT_NAME = '快速对话';
  var quickChatBusy = false;

  function quickChatDir() {
    // 主程序的文件夹浏览接口会把 ~ 换成用户目录
    return api('/api/file-tree/browse-filesystem?path=' + enc('~')).then(function (result) {
      var homeDir = result.ok && result.body && typeof result.body.path === 'string' ? result.body.path : '';
      return homeDir ? homeDir.replace(/\/+$/, '') + '/' + QUICK_CHAT_DIR : null;
    });
  }

  // 找到“快速对话”项目，没有就建（文件夹不存在时主程序会建）。以前归档过的会被重新用上，但还是归档状态，要恢复。
  // 返回 { projectId, fullPath }，失败时提示并返回 null。
  function quickChatProject() {
    return Promise.all([quickChatDir(), projectList()]).then(function (results) {
      var dir = results[0];
      var list = results[1];
      if (!dir || !list) { toast('连不上本地服务'); return null; }
      var found = list.find(function (project) { return project.fullPath === dir; });
      if (found) { return found; }
      return send('POST', '/api/projects/create-project', { path: dir, customName: QUICK_CHAT_NAME }).then(function (result) {
        var project = result.ok && result.body && result.body.project;
        if (!project || !project.projectId) { toast(errorText(result, '建快速对话项目失败')); return null; }
        if (!project.isArchived) { return project; }
        return send('POST', '/api/projects/' + enc(project.projectId) + '/restore').then(function (restored) {
          if (!restored.ok) { toast(errorText(restored, '恢复快速对话项目失败')); return null; }
          return project;
        });
      });
    });
  }

  // text 是输入框里的话：登记给 launcher，新开的 Claude 把它当第一条消息。空的就开一个空白对话。
  // target：在哪个项目里开（{ projectId, fullPath }），不给就是“快速对话”。返回是否开成了（输入框据此决定清不清空）。
  function quickChat(text, target) {
    if (quickChatBusy) { return Promise.resolve(false); }
    quickChatBusy = true;
    return (target ? Promise.resolve(target) : quickChatProject()).then(function (project) {
      if (!project) { return false; }
      var register = text
        ? send('POST', '/__local/quick-prompt', { projectPath: project.fullPath, prompt: text })
        : Promise.resolve(null);
      return register.then(function (result) {
        if (result && !result.ok) {
          // 老 launcher 没有这个接口（要重启 launcher 才有）：不开对话，免得输入的话丢了
          toast(result.status === 404 ? '要重启 launcher 才能把输入的话带进新对话' : errorText(result, '没能带上输入的内容'));
          return false;
        }
        if (home.open) { loadProjects(); }
        newSessionWhenReady(project.projectId, result && result.body && result.body.id);
        return true;
      });
    }).then(function (started) {
      quickChatBusy = false;
      return started;
    });
  }

  // 主页顶上的快速对话输入框。Enter 发出，Shift+Enter 换行；输入法选字时的 Enter 不算。
  var QUICK_DRAFT = 'local-quick-draft';
  function quickChatBox(target) {
    var input = el('textarea', {
      class: 'lh-quick-input', rows: '1', 'aria-label': '快速对话',
      placeholder: isMobile() ? '问点什么，开始新对话' : '问点什么，回车直接开始新对话（Shift+Enter 换行，空着回车开空白对话）',
      oninput: function () { fit(); try { sessionStorage.setItem(QUICK_DRAFT, input.value); } catch (e) { /* 只是记不住草稿 */ } },
      onkeydown: function (event) {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
          event.preventDefault();
          submit();
        }
      },
    });
    try { input.value = sessionStorage.getItem(QUICK_DRAFT) || ''; } catch (e) { /* 没有草稿 */ }
    function fit() {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 200) + 'px';
    }
    function submit() {
      var text = input.value.trim();
      quickChat(text, target && target()).then(function (started) {
        if (!started) { return; }
        input.value = '';
        try { sessionStorage.removeItem(QUICK_DRAFT); } catch (e) { /* 只是没删掉草稿 */ }
      });
    }
    var box = el('div', { class: 'lh-quick', title: '在 ~/' + QUICK_CHAT_DIR + '（项目“' + QUICK_CHAT_NAME + '”）里开新对话' }, [
      icon('chat', 'lh-quick-icon'), input,
      btn('', { icon: 'play', cls: 'primary', title: '开始对话（Enter）', onclick: submit }),
    ]);
    setTimeout(fit, 0);
    return { node: box, input: input };
  }

  // 在主程序自带的编辑器里打开文件（编辑器面板在 Shell 旁边打开）。
  function openFileInEditor(filePath) {
    var open = L.findInReact(function (props) {
      return typeof props.onFileOpen === 'function' && typeof props.onNavigateToSession === 'function' ? props.onFileOpen : null;
    });
    if (!open) { toast('编辑器还没准备好'); return false; }
    open(filePath);
    return true;
  }

  function openInFinder(projectId, filePath) {
    if (!projectId) { toast('先选择一个项目'); return; }
    send('POST', '/__local/open-finder', filePath ? { projectId: projectId, path: filePath } : { projectId: projectId })
      .then(function (result) {
        toast(result.ok ? (filePath ? '已在 Finder 中显示' : '已在 Finder 中打开') : errorText(result, '打开失败'));
      });
  }

  function openInTerminalWindow(sessionId) {
    send('POST', '/__local/open-terminal', { sessionId: sessionId }).then(function (result) {
      toast(result.ok ? '已在终端窗口打开' : errorText(result, '打开失败'));
    });
  }

  // 要等 React 已经换到目标再切 Shell：切早了 Shell 会先连上旧的会话，多开一个终端。
  function showShellWhen(check) {
    if (workspaceTab() === 'shell') { return; }
    whenReady(check, function () {
      if (workspaceTab() !== 'shell') { L.setAppTab('shell'); }
    });
  }

  // 打开一条会话（在 Shell 里恢复）。info 用来先把标签画出来：{ title, projectId, projectName }。
  function openSession(sessionId, info) {
    sessionId = String(sessionId);
    var projectId = (info && info.projectId) || tabProjectOf(sessionId);
    tabs.followKey = null;
    markViewing();
    if (projectId) { hintFilesProject(projectId); }
    closeHome();
    closeFilesDrawer();
    // 刚关掉的会话又打开（比如恢复关掉的项目）：主程序选中的还是它，Shell 不会重新连接，
    // 还挂在已经结束的终端上。等 Shell 显示出来后让它重连一次（Refresh：终端在就接上，不在就重新恢复）。
    var reconnect = Boolean(tabs.closedAt[sessionId]) && selectedSessionId() === sessionId;
    addPendingTab(Object.assign({}, info || {}, { sessionId: sessionId, projectId: projectId || null }));
    if (L.currentSessionId() !== sessionId) {
      L.navigateTo('/session/' + enc(sessionId));
    }
    tabs.signature = '';
    renderTabs();
    syncFiles();
    showShellWhen(function () { return selectedSessionId() === sessionId; });
    if (reconnect) {
      whenReady(function () {
        return workspaceTab() === 'shell' && selectedSessionId() === sessionId && shellRestartCallback();
      }, function (restart) { restart(); });
    }
  }

  function tabProjectOf(sessionId) {
    var tab = allTabs().find(function (item) { return item.sessionId === sessionId; });
    return tab ? tab.projectId : null;
  }

  // 关掉项目时记下了会话（见 closeTabs）：{ count, closedAt }，没有是 null。
  function closedWorkspace(projectId) {
    var project = appProject(projectId);
    var path = project && (project.fullPath || project.path);
    return path && tabs.closed[path] ? Object.assign({ path: path }, tabs.closed[path]) : null;
  }

  // 恢复关闭项目时开着的全部会话：服务器在后台一个个恢复，然后打开当时正看着的那个。
  function restoreWorkspace(projectId, closed, info) {
    if (home.restoring) { return; }
    home.restoring = true;
    if (closed.count > 1) { toast('正在恢复 ' + closed.count + ' 个会话…'); }
    send('POST', '/__local/workspace/restore', {
      projectPath: closed.path, colorScheme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
    }).then(function (result) {
      home.restoring = false;
      delete tabs.closed[closed.path];
      var body = (result.ok && result.body) || {};
      if (!result.ok || !body.active) {
        toast(errorText(result, '没能恢复关闭前的会话') + '，改为继续最近的对话');
        openProject(projectId, true);
        return;
      }
      if (body.failed) { toast(body.failed + ' 个会话没能恢复，下次“继续”时再试'); }
      openSession(body.active, info);
      refreshTabs();
    });
  }

  // 打开项目：关掉时记下了会话就全部恢复；否则继续最近的一条对话；项目还没有对话时才新开。
  function openProject(projectId, latestOnly) {
    var closed = latestOnly ? null : closedWorkspace(projectId);
    if (closed) {
      var owner = (home.projects || []).find(function (item) { return item.projectId === projectId; }) || appProject(projectId);
      restoreWorkspace(projectId, closed, { projectId: projectId, projectName: owner && owner.displayName });
      return;
    }
    var known = (home.sessions[projectId] && home.sessions[projectId].items[0])
      || L.latestSessionOf(appProject(projectId)) || null;
    var project = (home.projects || []).find(function (item) { return item.projectId === projectId; }) || appProject(projectId);
    var info = { projectId: projectId, projectName: project && project.displayName };
    if (known) {
      openSession(known.id, Object.assign(info, { title: sessionTitle(known) }));
      return;
    }
    api('/api/projects/' + enc(projectId) + '/sessions?limit=1&offset=0').then(function (result) {
      var latest = result.ok && (unwrap(result.body) || {}).sessions;
      latest = latest && latest[0];
      if (latest) {
        openSession(latest.id, Object.assign(info, { title: sessionTitle(latest) }));
      } else {
        newSession(projectId);
      }
    });
  }

  // 在项目里开一个新的 Claude（明确要新对话时用；也用来回到还没有会话 ID 的新对话标签）。
  function newSession(projectId, existingTab, proposalId) {
    var select = appCallback('onProjectSelect');
    var project = appProject(projectId);
    if (!select || !project) { toast('没找到这个项目，刷新页面后再试'); return; }
    // 已经选着这个项目、地址也在 /、也没有选中的会话时，主程序认为什么都没变，Shell 不会重新连接，要让它重连一次。
    // 注意主程序回到 / 时不会清掉选中的会话（只在地址带会话 ID 时更新它）：从一个对话打开主页再点“新对话”，
    // 选中的还是那个对话，这时重连会接回它。所以有选中的会话就走“选择项目”，它会清掉会话，Shell 随之按新对话重连。
    var current = L.selectedProject();
    var samePage = Boolean(current) && current.projectId === projectId && window.location.pathname === '/'
      && !selectedSessionId();
    var restart = samePage ? shellRestartCallback() : null;
    markViewing();
    hintFilesProject(projectId);
    closeHome();
    closeFilesDrawer();
    // 新对话一定开新终端；回到还没有会话 ID 的新对话标签时接回它自己的终端。
    L.allowNewSession(project.fullPath || project.path, existingTab ? existingTab.key : null, proposalId);
    tabs.followKey = existingTab ? existingTab.key : null;
    if (!existingTab) {
      addPendingTab({ sessionId: null, projectId: projectId, projectName: project.displayName, follow: true });
    }
    if (restart) {
      restart();
    } else if (samePage) {
      L.setAppTab('shell'); // Shell 还没显示：显示出来时会自己连接
    } else {
      select(project);
    }
    syncFiles();
    showShellWhen(function () {
      var current = L.selectedProject();
      return window.location.pathname === '/' && current && current.projectId === projectId && !selectedSessionId();
    });
  }

  // Shell 顶部 Refresh 按钮的处理函数：让 Shell 断开再重新连接（发一次 init）。Shell 没显示时找不到。
  function shellRestartCallback() {
    return L.findInReact(function (props) {
      return typeof props.onRestart === 'function' && 'restartLabel' in props ? props.onRestart : null;
    });
  }

  // 新对话发出第一条消息后，Claude 有了会话 ID：地址从 / 跟到这个会话，刷新页面也回到它。
  function followNewSession() {
    if (!tabs.followKey || home.open) { return; }
    var tab = tabs.server.find(function (item) { return item.key === tabs.followKey; });
    if (!tab) {
      if (!tabs.pending.some(function (item) { return !item.sessionId; })) { tabs.followKey = null; }
      return;
    }
    if (!tab.sessionId) { return; }
    tabs.followKey = null;
    if (window.location.pathname === '/') {
      if (L.keepShellFor) { L.keepShellFor(null, tab.sessionId); } // 还是这个终端，不用重连
      L.navigateTo('/session/' + enc(tab.sessionId));
    }
  }

  // 只保留 Shell 和 Source Control：别的标签页（聊天、文件、任务、插件……）一出现就切回 Shell。
  function enforceWorkspaceTabs() {
    if (L.ALLOWED_TABS.indexOf(workspaceTab()) === -1) {
      L.setAppTab('shell');
    }
  }

  // ================= 顶部标签栏 =================
  // 下面代码里的 tab 是一个会话（一个运行 Claude 的终端）。标签栏按项目合并显示，见 projectTabs；
  // 项目里的各个会话在侧边栏的“会话”里切换，见 renderSessions。
  // 服务端只在终端真正启动后才知道有这个标签，打开会话时先在这里画一个“待定”的标签，
  // 服务端报上来以后换成正式的；20 秒还没出现（比如恢复失败）就去掉。

  // closing：点了关闭的标签马上去掉，服务器那边终端退出要一两秒，期间轮询结果里也不再显示它。
  // serverOffset：服务器时钟减本机时钟，“看过到什么时候”按服务器的时间记，才能和 Claude 写的 statusAt 比。
  var tabs = {
    server: [], pending: [], background: [], last: pref('local-last-session', {}), loggedIn: false, signature: '', closedAt: {}, busy: false, again: false,
    closing: {}, serverOffset: 0,
    order: pref('local-tab-order', []), // 拖出来的顺序：项目的 key，见 installTabDrag
    dragging: false,
    closed: {}, // 关掉时记下了会话的项目：{ 项目路径: { count, closedAt } }，见 restoreWorkspace
  };
  var ORDER_PREF = 'local-tab-order';
  if (!Array.isArray(tabs.order)) { tabs.order = []; }
  var PENDING_MS = 20000;
  var CLOSING_MS = 10000;

  // ---------- 圆点 ----------
  // 绿：Claude 正在运行（回答、跑工具）。橙：停下来等你选择（确认权限等），一直亮到它不再等。
  // 蓝：有新消息——Claude 的状态在你上次看这个标签之后变过（多半是答完了）。灰：空闲，没有没看过的消息。
  // 正在看的标签不会变蓝；橙色是状态，正在看也照样亮。
  // “看过到什么时候”记在本浏览器里（localStorage），按终端（保存键 + 进程号）区分。
  var SEEN_PREF = 'local-tab-seen';
  var seen = pref(SEEN_PREF, {});
  if (!seen || typeof seen !== 'object') { seen = {}; }

  function tabUid(tab) {
    return tab.key + '@' + (tab.pid || '');
  }

  function serverNow() {
    return Date.now() + tabs.serverOffset;
  }

  // 这个页面现在正看着哪个标签（主页开着、页面在后台时都不算在看）。
  function viewingKey() {
    return home.open || document.hidden ? null : pageTabKey();
  }

  function markSeen(key) {
    var tab = key && tabs.server.find(function (item) { return item.key === key; });
    if (!tab) { return; }
    seen[tabUid(tab)] = Math.max(seen[tabUid(tab)] || 0, serverNow());
    savePref(SEEN_PREF, seen);
  }

  // 每次拿到服务器的标签列表后：第一次见到的标签按“已看过”算（不然刷新页面后全变蓝），正在看的标签更新为已看过，
  // 已经没有的标签删掉记录。
  function updateSeen() {
    var viewing = viewingKey();
    var next = {};
    tabs.server.concat(tabs.background).forEach(function (tab) {
      var uid = tabUid(tab);
      // 刚启动的 Claude 还没写状态时先不记：等它第一次写（启动时的 idle）再按那次算看过，否则启动就显示蓝点。
      var value = uid in seen ? seen[uid] : tab.statusAt;
      if (tab.key === viewing) { value = Math.max(value || 0, serverNow()); }
      if (value) { next[uid] = value; }
    });
    seen = next;
    savePref(SEEN_PREF, seen);
  }

  // pending（启动中）、busy（绿）、waiting（橙，等你选择）、unread（蓝，新消息）、idle（灰）
  function dotState(tab) {
    if (tab.pending) { return 'pending'; }
    if (tab.status === 'busy') { return 'busy'; }
    if (tab.status === 'waiting') { return 'waiting'; }
    var uid = tabUid(tab);
    if (tab.statusAt && uid in seen && tab.statusAt > seen[uid] && tab.key !== viewingKey()) { return 'unread'; }
    return 'idle';
  }

  var DOT_CLASS = { pending: ' pending', busy: ' on', waiting: ' waiting', unread: ' unread', idle: '' };

  function dotText(tab) {
    var state = dotState(tab);
    if (state === 'pending') { return '正在启动…'; }
    if (state === 'busy') { return 'Claude 正在运行'; }
    if (state === 'waiting') { return tab.waitingFor === 'dialog open' ? '开着一个弹窗' : '等你选择' + (tab.waitingFor ? '（' + tab.waitingFor + '）' : ''); }
    return state === 'unread' ? 'Claude 有新消息' : '空闲';
  }

  function tabDot(tab) {
    return el('span', { class: 'lt-dot' + DOT_CLASS[dotState(tab)] });
  }

  // 这个页面要换去看别的标签：原来看着的那个记为看过（它之后的新消息才算新的），切过去后马上刷新一次状态。
  function markViewing() {
    markSeen(pageTabKey());
    [400, 1200, 2500].forEach(function (ms) { setTimeout(refreshTabs, ms); });
  }

  function acceptServerTabs(list, now) {
    var clientNow = Date.now();
    if (typeof now === 'number') { tabs.serverOffset = now - clientNow; }
    var listed = {};
    list.forEach(function (tab) { listed[tab.key] = true; });
    Object.keys(tabs.closing).forEach(function (key) {
      if (!listed[key] || clientNow - tabs.closing[key] > CLOSING_MS) { delete tabs.closing[key]; }
    });
    var before = {};
    tabs.server.forEach(function (tab) { before[tab.key] = tab.statusAt; });
    tabs.server = list.filter(function (tab) { return !tabs.closing[tab.key]; });
    // 文件目录这个项目里有 Claude 的状态变了（多半是刚改完文件）：马上重新读目录。
    if (files.projectId && filesVisible() && tabs.server.some(function (tab) {
      return tab.projectId === files.projectId && tab.key in before && before[tab.key] !== tab.statusAt;
    })) {
      loadFiles();
      refreshRemoteDirs(); // Claude 也可能在远程改了文件
    }
  }

  function allTabs() {
    return tabs.server.concat(tabs.pending);
  }

  // 后台运行、还没有标签的 Claude；刚点开的已经有待定标签，不重复列。
  function backgroundSessions() {
    return tabs.background.filter(function (item) {
      return !allTabs().some(function (tab) { return tabHasSession(tab, item.sessionId); });
    });
  }

  // ---------- 按项目合并 ----------
  function projectKey(tab) {
    return tab.projectId || (tab.projectPath ? 'path:' + tab.projectPath : 'tab:' + tab.key);
  }

  // 标签栏上的项目标签。拖过的按拖出来的顺序，其余的跟在后面，按项目里最早打开的会话排：[{ key, projectId, name, path, tabs, background }]
  function projectTabs() {
    var groups = [];
    function groupOf(key) { return groups.find(function (item) { return item.key === key; }); }
    allTabs().forEach(function (tab) {
      var key = projectKey(tab);
      var group = groupOf(key);
      if (!group) {
        group = { key: key, projectId: tab.projectId, name: '', path: '', tabs: [], background: [] };
        groups.push(group);
      }
      group.name = group.name || tab.projectName || '';
      group.path = group.path || tab.projectPath || '';
      group.tabs.push(tab);
    });
    backgroundSessions().forEach(function (item) {
      var group = groupOf(projectKey(item));
      if (group) { group.background.push(item); }
    });
    function rank(group) { var at = tabs.order.indexOf(group.key); return at < 0 ? tabs.order.length : at; }
    return groups.sort(function (a, b) { return rank(a) - rank(b); });
  }

  // 点项目标签时去哪个会话：上次在这个项目里看的那个；没有就去最近有动静的。
  function landingTab(group) {
    return group.tabs.find(function (tab) { return tab.key === tabs.last[group.key]; })
      || group.tabs.slice().sort(function (a, b) { return (b.statusAt || 0) - (a.statusAt || 0); })[0];
  }

  function rememberLast(activeKey) {
    var tab = activeKey && tabs.server.find(function (item) { return item.key === activeKey; });
    if (!tab || tabs.last[projectKey(tab)] === tab.key) { return; }
    tabs.last[projectKey(tab)] = tab.key;
    savePref('local-last-session', tabs.last);
  }

  // 点项目标签：切到这个项目；已经在这个项目里就打开侧边栏的会话列表。
  function activateProject(group) {
    var activeKey = activeTabKey();
    if (group.tabs.some(function (tab) { return tab.key === activeKey; })) {
      showSide('sessions');
    } else {
      activateTab(landingTab(group));
    }
  }

  function sameTab(a, b) {
    return a.sessionId ? a.sessionId === b.sessionId : (!b.sessionId && a.projectId === b.projectId);
  }

  // /clear 后网页跟到新会话之前，页面上还是旧会话，服务器在 previousSessionId 里告诉我们。
  function tabHasSession(tab, sessionId) {
    return Boolean(sessionId) && (tab.sessionId === sessionId || tab.previousSessionId === sessionId);
  }

  // 明确点的“新对话”（follow）一定是一个新标签，即使这个项目已经有还没发消息的新对话标签。
  function addPendingTab(info) {
    if (!tabs.loggedIn) { return; }
    if (!(info.follow && !info.sessionId) && allTabs().some(function (tab) { return sameTab(info, tab); })) { return; }
    tabs.pending.push({
      key: 'pending:' + (info.sessionId ? 's:' + info.sessionId : 'p:' + info.projectId + ':' + Date.now()),
      pending: true,
      sessionId: info.sessionId || null,
      projectId: info.projectId || null,
      projectName: info.projectName || '',
      projectPath: info.projectPath || '',
      title: info.title || null,
      follow: Boolean(info.follow),
      connected: true,
      createdAt: Date.now(),
      knownKeys: tabs.server.map(function (tab) { return tab.key; }),
    });
    renderTabs();
    [300, 800, 1600, 3000, 6000].forEach(function (ms) { setTimeout(refreshTabs, ms); });
  }

  function settlePending() {
    var now = Date.now();
    tabs.pending = tabs.pending.filter(function (pending) {
      if (now - pending.createdAt > PENDING_MS) { return false; }
      var settled = tabs.server.find(function (tab) {
        return pending.sessionId
          ? tabHasSession(tab, pending.sessionId)
          : tab.projectId === pending.projectId && pending.knownKeys.indexOf(tab.key) === -1;
      });
      if (settled && pending.follow && !tabs.followKey) { tabs.followKey = settled.key; }
      return !settled;
    });
  }

  // 当前页面对应哪个标签：会话页面看会话；新对话页面看项目（只有还没有会话 ID 的标签才对应它）。
  function activeTabKey() {
    return home.open ? null : pageTabKey();
  }

  // 不管主页开没开，页面后面的 Shell 接着的是哪个标签。
  function pageTabKey() {
    var sessionId = L.currentSessionId();
    var list = allTabs();
    var hit = sessionId && list.find(function (tab) { return tabHasSession(tab, sessionId); });
    if (hit) { return hit.key; }
    if (!sessionId && window.location.pathname === '/' && tabs.followKey
      && list.some(function (tab) { return tab.key === tabs.followKey; })) {
      return tabs.followKey;
    }
    if (!sessionId && window.location.pathname === '/') {
      var project = list.some(function (tab) { return !tab.sessionId; }) && currentProject();
      // 刚点的“新对话”还在启动：选中它，而不是这个项目里更早的新对话标签。
      hit = project && tabs.pending.find(function (tab) { return tab.follow && !tab.sessionId && tab.projectId === project.projectId; });
      hit = hit || (project && list.find(function (tab) { return !tab.sessionId && tab.projectId === project.projectId; }));
      if (hit) { return hit.key; }
    }
    return null;
  }

  // 用别的方式到了一个会话的 Shell（比如 /clear 后跟过去），也马上补一个标签。
  function ensureCurrentTab() {
    if (home.open || workspaceTab() !== 'shell') { return; }
    var sessionId = L.currentSessionId();
    if (!sessionId || Date.now() - (tabs.closedAt[sessionId] || 0) < 5000) { return; }
    if (allTabs().some(function (tab) { return tabHasSession(tab, sessionId); })) { return; }
    var session = L.findInReact(function (props) {
      return props.selectedSession && String(props.selectedSession.id) === sessionId ? props.selectedSession : null;
    });
    var project = currentProject();
    addPendingTab({
      sessionId: sessionId,
      title: session ? sessionTitle(session) : null,
      projectId: project && project.projectId,
      projectName: project && project.displayName,
    });
  }

  function tabLabel(tab) {
    return tab.title || (tab.sessionId ? '会话' : '新对话');
  }

  function activateTab(tab) {
    if (tab.sessionId) {
      openSession(tab.sessionId, { projectId: tab.projectId, projectName: tab.projectName, title: tab.title });
    } else if (tab.projectId) {
      newSession(tab.projectId, tab); // 接回还没有会话 ID 的新对话终端
    } else {
      toast('这个终端的项目已不在列表里');
    }
  }

  function closedElsewhere(tab) {
    if (tab.sessionId) { tabs.closedAt[tab.sessionId] = Date.now(); }
    toast('这个会话在别的设备上关掉了');
    var groups = projectTabs();
    var group = groups.find(function (item) { return item.key === projectKey(tab); }) || groups[0];
    if (group) { activateTab(landingTab(group)); } else { openHome(); }
  }

  function closeTab(tab) {
    closeTabs([tab]);
  }

  // 结束同一个项目里的一个或多个会话。
  function closeTabs(list) {
    var activeKey = activeTabKey();
    var wasActive = list.some(function (tab) { return tab.key === activeKey; });
    var key = projectKey(list[0]);
    var groups = projectTabs();
    var groupIndex = groups.findIndex(function (group) { return group.key === key; });
    var order = sessionOrder(groups[groupIndex]).filter(function (row) { return !row.tab.background; });
    var index = order.findIndex(function (row) { return row.tab.key === list[0].key; });
    // 项目里的会话全关掉时，先让服务器记下它们（按侧边栏的顺序，父会话在前），下次“继续”这个项目时全部恢复。
    var closingAll = order.every(function (row) { return list.some(function (tab) { return tab.key === row.tab.key; }); });
    var landing = groups[groupIndex] && landingTab(groups[groupIndex]);
    var saved = closingAll && order.some(function (row) { return row.tab.sessionId; })
      ? send('POST', '/__local/workspace/save', {
        sessions: order.map(function (row) { return { key: row.tab.key, parentKey: row.tab.parentKey || null }; }),
        activeKey: wasActive ? activeKey : (landing ? landing.key : null),
      }).catch(function () { return null; })
      : Promise.resolve(null);
    // 先从界面上去掉，再通知服务器；失败了再放回来。
    list.forEach(function (tab) {
      tabs.closing[tab.key] = Date.now();
      if (tab.sessionId) { tabs.closedAt[tab.sessionId] = Date.now(); }
    });
    tabs.server = tabs.server.filter(function (item) { return !tabs.closing[item.key]; });
    if (wasActive) {
      // 先切到同一个项目里相邻的会话（列表里的下一个，没有就上一个）；项目里没有了就到相邻的项目，都没有就回主页。
      var rest = order.filter(function (row) { return !tabs.closing[row.tab.key]; });
      var left = projectTabs();
      var group = left[Math.min(groupIndex, left.length - 1)];
      if (rest.length) { activateTab(rest[Math.min(index, rest.length - 1)].tab); }
      else if (group) { activateTab(landingTab(group)); }
      else { openHome(); }
    }
    tabs.signature = '';
    renderTabs();
    renderSessions();
    renderHomeParts();
    saved.then(function () { return Promise.all(list.map(function (tab) {
      return send('POST', '/__local/tabs/close', { key: tab.key }).then(function (result) {
        if (!result.ok && result.status !== 404) {
          delete tabs.closing[tab.key];
          if (tab.sessionId) { delete tabs.closedAt[tab.sessionId]; }
          toast(errorText(result, '关闭失败'));
        }
      });
    })); }).then(refreshTabs);
  }

  // Shell 顶部的 Exit（原 Disconnect）：结束这个 Claude 并关掉标签，和标签上的 × 一样要点两次。
  // 按钮是主程序画的，不能改它里面的内容，确认状态只加一个 class，文字用 CSS 换。
  // 当前页面没有对应的标签时（比如普通 Shell）照原样断开连接。
  function installShellExit() {
    document.addEventListener('click', function (event) {
      var button = event.target && event.target.closest ? event.target.closest('button') : null;
      if (!button || !button.closest(WORKSPACE) || !button.classList.contains('bg-red-600')
        || !button.querySelector('svg.lucide-x')) {
        return;
      }
      var key = pageTabKey();
      var tab = key && allTabs().find(function (item) { return item.key === key; });
      if (!tab || tab.pending) { return; }
      event.preventDefault();
      event.stopPropagation();
      if (!button.classList.contains('local-exit-confirm')) {
        button.classList.add('local-exit-confirm');
        setTimeout(function () { button.classList.remove('local-exit-confirm'); }, 3000);
        return;
      }
      button.classList.remove('local-exit-confirm');
      closeTab(tab);
    }, true);
  }

  // Shell 顶部按钮那一排（Bypass、Exit、Refresh）最前面放“在终端打开”：在 Mac 的终端窗口里打开当前对话，
  // 正在运行的会接到同一个 Claude 上，不另开。那一排是主程序画的，只在最前面插一个自己的按钮，
  // 样式照抄旁边的 Refresh；主程序重画掉了就再插回去。只在这台 Mac 上打开页面时显示。
  function syncTerminalButton() {
    var existing = document.getElementById('local-open-terminal');
    var icon_ = IS_LOCAL ? document.querySelector(WORKSPACE + ' .bg-card.border-b button svg.lucide-rotate-ccw') : null;
    var refresh = icon_ && icon_.closest('button');
    var header = refresh && refresh.closest('.bg-card.border-b');
    var row = header && header.querySelector('.h-2.w-2.rounded-full') ? refresh.parentElement : null; // 有连接状态圆点的才是 Shell 顶部
    if (!row || !L.currentSessionId()) {
      if (existing) { existing.remove(); }
      return;
    }
    if (!existing) {
      existing = el('button', {
        type: 'button', id: 'local-open-terminal',
        title: '在终端窗口打开当前对话（接上正在运行的 Claude，关掉窗口不会结束它）',
        onclick: function () { var id = L.currentSessionId(); if (id) { openInTerminalWindow(id); } },
      }, [icon('terminal'), el('span', { text: '在终端打开' })]);
    }
    if (existing.className !== refresh.className) { existing.className = refresh.className; }
    if (row.firstElementChild !== existing) { row.insertBefore(existing, row.firstChild); }
  }

  function ensureTabBar() {
    var bar = document.getElementById('local-tabs');
    if (bar) { return bar; }
    bar = el('nav', { id: 'local-tabs', 'aria-label': '标签页' }, [
      el('button', { type: 'button', class: 'lt-home', title: '主页', onclick: function () { toggleHome(); } }, [
        icon('home'), el('span', { class: 'lt-home-label', text: '主页' }),
      ]),
      el('button', {
        type: 'button', class: 'lt-files', title: '打开侧边栏', 'aria-label': '打开侧边栏',
        onclick: function () { toggleFiles(); },
      }, [icon('panel')]),
      el('div', { class: 'lt-strip' }, [
        el('div', { class: 'lt-list', role: 'tablist', onscroll: function () { updateTabEdges(); } }),
        tabEdge('left'),
        tabEdge('right'),
      ]),
      // 手机上标签条换成这一个：当前在看的对话，点开是所有打开着的对话（底部面板）
      el('button', { type: 'button', class: 'lt-current', 'aria-label': '切换对话', onclick: function () { openSwitcher(); } }, [
        el('span', { class: 'lt-dot' }),
        el('span', { class: 'lt-cur-text' }, [el('span', { class: 'lt-cur-title' }), el('span', { class: 'lt-cur-proj' })]),
        icon('chevron', 'lt-cur-arrow'),
        el('span', { class: 'lt-cur-badge', hidden: true }),
      ]),
      el('button', { type: 'button', class: 'lt-search', title: '搜索所有对话和记忆（' + SEARCH_KEY + '）', 'aria-label': '搜索所有对话和记忆', onclick: function () { if (L.openSearch) { L.openSearch(); } } }, [icon('search')]),
      el('button', {
        type: 'button', class: 'lt-upload', title: '传照片或文件给 Claude', 'aria-label': '传照片或文件给 Claude', hidden: true,
        onclick: function () { toggleUploadMenu(); },
      }, [icon('clip'), el('span', { class: 'lt-upload-text' })]),
    ]);
    document.body.appendChild(bar);
    installTabDrag(bar.querySelector('.lt-list'));
    window.addEventListener('resize', updateTabEdges);
    return bar;
  }

  // ---------- 手机：顶栏中间的“当前对话”和切换面板 ----------
  function syncCurrent(bar, groups, activeKey) {
    var button = bar.querySelector('.lt-current');
    if (!button) { return; }
    var group = groups.find(function (item) { return item.tabs.some(function (tab) { return tab.key === activeKey; }); });
    var tab = group && group.tabs.find(function (item) { return item.key === activeKey; });
    var title = home.open || !tab ? '主页' : tabLabel(tab);
    var project = home.open || !group ? (groups.length ? groups.reduce(function (sum, item) { return sum + item.tabs.length; }, 0) + ' 个对话开着' : '') : (group.name || shortPath(group.path));
    var state = home.open || !tab ? 'idle' : dotState(tab);
    // 别的对话在等你选择、有新消息：标题旁边一个小点（标签条上会亮的那些）
    var others = rankStates(groups.reduce(function (list, item) {
      return list.concat(item.tabs.filter(function (one) { return one.key !== activeKey; }).map(dotState));
    }, []));
    var text = [title, project, state, others].join('\n');
    if (button.dataset.text === text) { return; }
    button.dataset.text = text;
    button.querySelector('.lt-cur-title').textContent = title;
    button.querySelector('.lt-cur-proj').textContent = project;
    button.querySelector('.lt-cur-proj').hidden = !project;
    button.querySelector('.lt-dot').className = 'lt-dot' + DOT_CLASS[state];
    button.querySelector('.lt-dot').hidden = home.open || !tab;
    var badge = button.querySelector('.lt-cur-badge');
    badge.hidden = others !== 'waiting' && others !== 'unread';
    badge.className = 'lt-cur-badge' + (others === 'waiting' ? ' waiting' : '');
  }

  // 底部面板：手机上的菜单、列表都用它。往下拖、点外面、按 Esc 关掉。
  function openSheet(options) {
    var backdrop = el('div', { class: 'l-sheet-backdrop' });
    var body = el('div', { class: 'l-sheet-body' });
    var handle = el('div', { class: 'l-sheet-handle' }, [el('span')]);
    var sheet = el('div', { class: 'l-sheet', role: 'dialog', 'aria-label': options.title || '' }, [
      handle,
      options.title ? el('div', { class: 'l-sheet-head' }, [
        el('span', { class: 'l-sheet-title', text: options.title }),
        options.action || null,
        el('button', { type: 'button', class: 'l-sheet-x', 'aria-label': '关闭', onclick: function () { close(); } }, [icon('close')]),
      ]) : null,
      body,
    ]);
    var closed = false;
    function close() {
      if (closed) { return; }
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      sheet.classList.remove('open');
      backdrop.classList.remove('open');
      setTimeout(function () { sheet.remove(); backdrop.remove(); }, 220);
      if (options.onClose) { options.onClose(); }
    }
    function onKey(event) { if (event.key === 'Escape') { event.preventDefault(); close(); } }
    function refresh() { if (!closed) { body.replaceChildren.apply(body, [].concat(options.render(close)).filter(Boolean)); } }
    backdrop.addEventListener('click', close);
    document.addEventListener('keydown', onKey, true);
    // 拖把手或标题往下拉：跟着手指走，松手时拉下来超过 80px（或甩得快）就关掉
    var drag = null;
    function start(event) {
      if (event.target.closest('button')) { return; }
      drag = { y: event.touches[0].clientY, dy: 0, at: Date.now() };
      sheet.style.transition = 'none';
    }
    function move(event) {
      if (!drag) { return; }
      drag.dy = Math.max(0, event.touches[0].clientY - drag.y);
      sheet.style.transform = 'translateY(' + drag.dy + 'px)';
      event.preventDefault();
    }
    function end() {
      if (!drag) { return; }
      var fast = drag.dy > 30 && Date.now() - drag.at < 250;
      sheet.style.transition = '';
      sheet.style.transform = '';
      if (drag.dy > 80 || fast) { close(); }
      drag = null;
    }
    [handle, sheet.querySelector('.l-sheet-head')].filter(Boolean).forEach(function (node) {
      node.addEventListener('touchstart', start, { passive: true });
      node.addEventListener('touchmove', move, { passive: false });
      node.addEventListener('touchend', end);
      node.addEventListener('touchcancel', end);
    });
    refresh();
    document.body.append(backdrop, sheet);
    requestAnimationFrame(function () { requestAnimationFrame(function () { sheet.classList.add('open'); backdrop.classList.add('open'); }); });
    return { close: close, refresh: refresh, body: body };
  }

  // items：[{ icon, label, sub, danger, action }]，没有的填 null。danger 是点第二次时的提示，写了就要点两次。
  function openActions(title, items) {
    openSheet({
      title: title,
      render: function (close) {
        return items.filter(Boolean).map(function (item) {
          function run() { close(); item.action(); }
          var row = el('button', { type: 'button', class: 'l-sw-row' + (item.danger ? ' danger' : ''), onclick: function () {
            if (item.danger) { confirmFirst(row, item.danger, run); } else { run(); }
          } }, [
            icon(item.icon), el('span', { class: 'l-sw-main' }, [el('span', { class: 'l-sw-title', text: item.label }), item.sub ? el('span', { class: 'l-sw-sub', text: item.sub }) : null]),
          ]);
          return row;
        });
      },
    });
  }

  // 代替悬停按钮的 ⋯。items 是函数，点的时候才算，列出来的总是最新的
  function moreButton(title, items, cls) {
    return el('button', { type: 'button', class: 'l-more' + (cls ? ' ' + cls : ''), 'aria-label': '“' + title + '”的操作', 'aria-haspopup': 'menu', onclick: function (event) {
      event.stopPropagation();
      openActions(title, items());
    } }, [icon('more')]);
  }

  var switcher = null;
  // 手机顶栏只留标题和两个侧边栏按钮，其余的都收在切换面板最上面这一排
  function switcherTools(close) {
    var bar = document.getElementById('local-tabs');
    function tool(graphic, label, action, active) {
      return el('button', { type: 'button', class: 'l-sw-tool' + (active ? ' active' : ''), onclick: function () { close(); action(); } }, [graphic, el('span', { text: label })]);
    }
    // 顶栏上的按钮还在，只是藏起来了：能用的才列出来，点这里等于点它
    function borrowed(selector, label) {
      var button = bar && bar.querySelector(selector);
      if (!button || button.hidden) { return null; }
      var graphic = button.querySelector('svg').cloneNode(true);
      return tool(el('span', { class: 'l-sw-graphic' }, [graphic]), label || button.textContent.trim(), function () { button.click(); });
    }
    var reader = document.getElementById('local-reader-toggle');
    return el('div', { class: 'l-sw-tools' }, [
      tool(icon('home'), '主页', function () { if (!home.open) { openHome(); } }, home.open),
      tool(icon('search'), '搜索', function () { if (L.openSearch) { L.openSearch(); } }),
      borrowed('.lt-reader', reader && reader.dataset.mode === 'true' ? '终端' : '阅读'),
      borrowed('.lt-upload', '传文件'),
      borrowed('.lt-usage', null),
    ]);
  }

  function openSwitcher() {
    if (switcher) { switcher.close(); return; }
    switcher = openSheet({
      title: '打开着的对话',
      onClose: function () { switcher = null; },
      render: function (close) {
        var activeKey = activeTabKey();
        var rows = [switcherTools(close)];
        projectTabs().forEach(function (group) {
          var name = group.name || (group.path ? shortPath(group.path) : '会话');
          var closeAll = el('button', { type: 'button', class: 'l-sw-close', 'aria-label': '关闭 ' + name + ' 的所有对话',
            onclick: function () { confirmFirst(closeAll, group.tabs.length > 1 ? '结束 ' + group.tabs.length + ' 个?' : '结束?', function () { closeTabs(group.tabs); }); } }, [icon('close')]);
          rows.push(el('div', { class: 'l-sw-group' }, [el('span', { class: 'l-sw-group-name', text: name }), closeAll]));
          group.tabs.forEach(function (tab) {
            var active = !home.open && tab.key === activeKey;
            rows.push(el('button', { type: 'button', class: 'l-sw-row' + (active ? ' active' : ''), onclick: function () {
              close();
              if (!active) { activateTab(tab); }
            } }, [
              el('span', { class: 'lt-dot' + DOT_CLASS[dotState(tab)] }),
              el('span', { class: 'l-sw-main' }, [el('span', { class: 'l-sw-title', text: tabLabel(tab) }), el('span', { class: 'l-sw-sub', text: dotText(tab) })]),
            ]));
          });
        });
        if (rows.length === 1) { rows.push(el('div', { class: 'l-sw-empty', text: '还没有打开的对话，去主页开一个' })); }
        return rows;
      },
    });
  }

  // 手机上横着滑：右滑打开左边的会话列表（右边侧栏开着就是关掉它），左滑打开右边的任务、终端（左边开着就是关掉它）。
  // 在终端、输入框、能横着滚的东西（代码块、表格、筛选标签）上滑不算，那里横滑是它们自己的。
  (function swipe() {
    var start = null;
    // 返回 null：这里的横滑完全归它自己；否则返回手指下面能横着滚的那些元素（代码块、表格）和它们现在滚到哪
    function scrollers(node) {
      var list = [];
      for (; node && node !== document.body && node.nodeType === 1; node = node.parentElement) {
        if (node.matches('input, textarea, select, [contenteditable="true"], .xterm, .l-sheet, .lr-waiting.lr-prompt')) { return null; }
        if (node.scrollWidth > node.clientWidth + 2) {
          var overflow = getComputedStyle(node).overflowX;
          if (overflow === 'auto' || overflow === 'scroll') { list.push({ left: node.scrollLeft > 1, right: node.scrollLeft + node.clientWidth < node.scrollWidth - 1 }); }
        }
      }
      return list;
    }
    function right() { return L.side && L.side.isOpen(); }
    document.addEventListener('touchstart', function (event) {
      start = null;
      if (!isMobile() || event.touches.length !== 1 || !tabs.loggedIn || document.querySelector('.l-sheet')) { return; }
      var inner = scrollers(event.target);
      if (!inner) { return; }
      var touch = event.touches[0];
      start = { x: touch.clientX, y: touch.clientY, inner: inner, done: false };
    }, { passive: true, capture: true });
    function track(touch) {
      if (!start || start.done) { return; }
      var dx = touch.clientX - start.x;
      var dy = touch.clientY - start.y;
      if (Math.abs(dy) > 24 && Math.abs(dy) > Math.abs(dx)) { start = null; return; } // 在上下滚
      if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.7) { return; }
      start.done = true;
      // 代码块、表格往这个方向还能滚就是在滚它；已经到头了才算打开侧边栏
      if (start.inner.some(function (item) { return dx > 0 ? item.left : item.right; })) { return; }
      if (home.open) { // 主页：左右切换“对话”和“项目”
        if (phoneHome() && !home.selectedId && home.view === (dx > 0 ? 'projects' : 'recent')) { setPhoneView(dx > 0 ? 'recent' : 'projects'); }
        return;
      }
      if (dx > 0) {
        if (right()) { L.side.close(); } else if (!files.drawerOpen && filesProject()) { toggleFiles(); }
      } else if (files.drawerOpen) {
        toggleFiles();
      } else if (!right() && L.side && !home.open) {
        L.side.openLast();
      }
    }
    document.addEventListener('touchmove', function (event) { track(event.touches[0]); }, { passive: true, capture: true });
    // 滑得很快时中间的 touchmove 可能只来一两次，松手的位置也要算
    document.addEventListener('touchend', function (event) { track(event.changedTouches[0]); start = null; }, { passive: true, capture: true });
    document.addEventListener('touchcancel', function () { start = null; }, { passive: true, capture: true });
  })();

  function tabEdge(side) {
    return el('button', {
      type: 'button', class: 'lt-edge ' + side, hidden: true,
      onclick: function () { scrollToHiddenAlert(side); },
    }, side === 'left'
      ? [icon('chevron', 'lt-edge-arrow'), el('span', { class: 'lt-dot' }), el('span', { class: 'lt-edge-count' })]
      : [el('span', { class: 'lt-dot' }), el('span', { class: 'lt-edge-count' }), icon('chevron', 'lt-edge-arrow')]);
  }

  function renderTabs() {
    var root = document.documentElement;
    if (!tabs.loggedIn) {
      tabs.dragging = false;
      root.classList.remove('local-tabs-on', 'local-files-docked', 'local-files-shown', 'local-files-rail');
      ['local-tabs', 'local-files', 'local-files-backdrop', 'local-files-rail'].forEach(function (id) {
        var node = document.getElementById(id);
        if (node) { node.remove(); }
      });
      closeHome();
      return;
    }
    root.classList.add('local-tabs-on');
    root.classList.toggle('local-home-on', home.open);
    var bar = ensureTabBar();
    var activeKey = activeTabKey();
    if (activeKey) { tabs.lastActiveKey = activeKey; }
    if (tabs.announced !== activeKey) { // 右边侧栏（side.js）马上换成这个会话的，不等它自己的定时检查
      tabs.announced = activeKey;
      setTimeout(function () { window.dispatchEvent(new Event('local-tab-changed')); }, 0);
    }
    rememberLast(activeKey);
    bar.querySelector('.lt-home').classList.toggle('active', home.open);
    var filesButton = bar.querySelector('.lt-files');
    // 桌面上按钮在目录标题左边，收起后在左边的窄边里，标签栏不放；手机上没有窄边，抽屉关着时放在标签栏。
    filesButton.hidden = !filesProject() || !isMobile() || files.drawerOpen;
    syncUploadButton();

    var groups = projectTabs();
    syncCurrent(bar, groups, activeKey);
    var signature = JSON.stringify([groups, groups.map(function (group) { return group.tabs.concat(group.background).map(dotState); }), activeKey]);
    if (signature === tabs.signature || tabs.dragging) { return; } // 正在拖标签：放下时再画
    tabs.signature = signature;
    if (switcher) { switcher.refresh(); }
    var container = bar.querySelector('.lt-list');
    container.replaceChildren.apply(container, groups.map(function (group) {
      var all = group.tabs.concat(group.background);
      var count = group.tabs.length;
      var name = group.name || (group.path ? shortPath(group.path) : '会话');
      var starting = group.tabs.some(function (tab) { return tab.pending; });
      var close = starting ? null : el('button', {
        type: 'button', class: 'lt-close', 'aria-label': '关闭 ' + name,
        title: count > 1 ? '关闭标签并结束里面的 ' + count + ' 个会话' : '关闭标签并结束会话',
        onclick: function (event) {
          event.stopPropagation();
          confirmFirst(close, count > 1 ? '结束 ' + count + ' 个?' : '结束?', function () { closeTabs(group.tabs); });
        },
      }, [icon('close')]);
      var active = group.tabs.some(function (tab) { return tab.key === activeKey; });
      // 只有一个会话时把它的标题也写上；多个时写个数，具体的在侧边栏里看。
      var single = all.length === 1 ? tabLabel(all[0]) : '';
      var state = tabBarState(group);
      return el('div', {
        class: 'lt-tab' + (active ? ' active' : '') + (starting ? ' pending' : ''), 'data-project': group.key,
        'data-alert': state === 'waiting' || state === 'unread' ? state : null,
        role: 'tab', tabindex: '0', 'aria-selected': active ? 'true' : 'false',
        title: name + (group.path ? '\n' + shortPath(group.path) : '')
          + all.map(function (tab) { return '\n· ' + tabLabel(tab) + '：' + dotText(tab); }).join(''),
        onclick: function () { activateProject(group); },
        onkeydown: function (event) { if (event.key === 'Enter' && event.target === event.currentTarget) { activateProject(group); } },
      }, [
        el('span', { class: 'lt-dot' + DOT_CLASS[state] }),
        el('span', { class: 'lt-proj', text: name }),
        single ? el('span', { class: 'lt-title', text: single }) : el('span', { class: 'lt-count', text: String(all.length) }),
        close,
      ]);
    }));
    var activeNode = container.querySelector('.lt-tab.active');
    if (tabs.reveal) { // 刚拖完：停在放下的地方，不滚回正在看的那个
      activeNode = Array.from(container.children).find(function (node) { return node.getAttribute('data-project') === tabs.reveal; });
      tabs.reveal = null;
    }
    if (activeNode) { activeNode.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
    updateTabEdges();
  }

  // ---------- 拖动标签换顺序 ----------
  // 用鼠标或触控笔左右拖；手指在标签栏上滑动是滚动，不算拖。顺序按项目记在本浏览器里。
  // 拖着的标签跟着指针走，越过旁边标签的中线就让旁边的挪过去。拖的过程中标签栏不重画（见 renderTabs）。
  var DRAG_START = 5; // 动了这么多像素才算拖，不然是点
  var DRAG_EDGE = 36; // 靠近两头这么近时自动滚动

  function installTabDrag(list) {
    var drag = null;
    var endedAt = 0;

    function tabNodes() { return Array.from(list.querySelectorAll('.lt-tab')); }

    function place() {
      var box = list.getBoundingClientRect();
      var node = drag.node;
      var first = list.firstElementChild;
      var last = list.lastElementChild;
      // 都按标签栏内容里的位置算，滚动了也对
      var left = Math.max(first.offsetLeft, Math.min(drag.x - box.left + list.scrollLeft - drag.grab, last.offsetLeft + last.offsetWidth - node.offsetWidth));
      // 只挪旁边的，拖着的这个节点不动
      for (var next = node.nextElementSibling; next && left + node.offsetWidth > next.offsetLeft + next.offsetWidth / 2; next = node.nextElementSibling) { list.insertBefore(next, node); }
      for (var before = node.previousElementSibling; before && left < before.offsetLeft + before.offsetWidth / 2; before = node.previousElementSibling) { list.insertBefore(before, node.nextSibling); }
      node.style.transform = 'translateX(' + (left - node.offsetLeft) + 'px)';
    }

    function scrollAtEdge() {
      if (!drag || !drag.moving) { return; }
      var box = list.getBoundingClientRect();
      var step = drag.x < box.left + DRAG_EDGE ? -8 : drag.x > box.right - DRAG_EDGE ? 8 : 0;
      if (step) {
        var was = list.scrollLeft;
        list.scrollLeft += step;
        if (list.scrollLeft !== was) { place(); }
      }
      drag.frame = requestAnimationFrame(scrollAtEdge);
    }

    function finish(keep) {
      if (!drag) { return; }
      var ended = drag;
      drag = null;
      document.removeEventListener('keydown', onKey, true);
      if (!ended.moving) { return; }
      cancelAnimationFrame(ended.frame);
      endedAt = Date.now();
      ended.node.classList.remove('dragging');
      ended.node.style.transform = '';
      document.documentElement.classList.remove('local-tab-dragging');
      tabs.dragging = false;
      if (keep) {
        var order = tabNodes().map(function (node) { return node.getAttribute('data-project'); });
        if (order.join('\n') !== ended.order.join('\n')) {
          tabs.order = order;
          savePref(ORDER_PREF, order);
        }
      }
      tabs.signature = ''; // 补上拖的时候没画的；取消时也靠它回到原来的顺序
      tabs.reveal = ended.node.getAttribute('data-project');
      renderTabs();
    }

    function onKey(event) {
      if (event.key !== 'Escape' || !drag || !drag.moving) { return; }
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }

    list.addEventListener('pointerdown', function (event) {
      var node = event.target.closest('.lt-tab');
      if (drag || !node || event.button !== 0 || event.pointerType === 'touch' || event.target.closest('.lt-close')) { return; }
      drag = { node: node, id: event.pointerId, x: event.clientX, from: event.clientX, grab: event.clientX - node.getBoundingClientRect().left, moving: false };
      document.addEventListener('keydown', onKey, true);
    });
    // 在整个窗口上听：一按下就甩出标签栏的也算
    window.addEventListener('pointermove', function (event) {
      if (!drag || event.pointerId !== drag.id) { return; }
      if (!(event.buttons & 1)) { finish(false); return; } // 在别处松开了，没收到
      drag.x = event.clientX;
      if (!drag.moving) {
        if (Math.abs(drag.x - drag.from) < DRAG_START) { return; }
        if (!drag.node.isConnected) { // 按下之后标签栏刚好重画过：换成新的那个
          var key = drag.node.getAttribute('data-project');
          drag.node = tabNodes().find(function (node) { return node.getAttribute('data-project') === key; });
          if (!drag.node) { finish(false); return; }
        }
        if (tabNodes().length < 2) { return; }
        drag.moving = true;
        drag.order = tabNodes().map(function (node) { return node.getAttribute('data-project'); });
        tabs.dragging = true;
        list.setPointerCapture(event.pointerId); // 指针移出标签栏、移出窗口也接着拖
        drag.node.classList.add('dragging');
        document.documentElement.classList.add('local-tab-dragging');
        drag.frame = requestAnimationFrame(scrollAtEdge);
      }
      place();
    });
    window.addEventListener('pointerup', function (event) { if (drag && event.pointerId === drag.id) { finish(true); } });
    window.addEventListener('pointercancel', function (event) { if (drag && event.pointerId === drag.id) { finish(false); } });
    list.addEventListener('lostpointercapture', function (event) { if (drag && event.pointerId === drag.id) { finish(false); } });
    // 松手后浏览器还会补一个点击，别当成点了标签
    list.addEventListener('click', function (event) {
      if (Date.now() - endedAt < 100) { event.stopPropagation(); event.preventDefault(); }
    }, true);
  }

  // 标签多了滚出去看不见时，那一侧有项目有新消息或在等你选择，就在标签栏边上放一个提示，点它滚过去。
  function hiddenAlerts(list) {
    var box = list.getBoundingClientRect();
    var result = { left: [], right: [] };
    list.querySelectorAll('.lt-tab[data-alert]').forEach(function (node) {
      var rect = node.getBoundingClientRect();
      // 被边上的提示盖住大半也算看不见
      if (rect.left + rect.width / 2 < box.left + 28) { result.left.push(node); }
      else if (rect.right - rect.width / 2 > box.right - 28) { result.right.push(node); }
    });
    result.left.reverse(); // 离可见区域最近的排前面
    return result;
  }

  function updateTabEdges() {
    var bar = document.getElementById('local-tabs');
    if (!bar) { return; }
    var list = bar.querySelector('.lt-list');
    var hidden = hiddenAlerts(list);
    ['left', 'right'].forEach(function (side) {
      var edge = bar.querySelector('.lt-edge.' + side);
      var nodes = hidden[side];
      edge.hidden = !nodes.length;
      if (!nodes.length) { return; }
      var waiting = nodes.filter(function (node) { return node.getAttribute('data-alert') === 'waiting'; }).length;
      edge.querySelector('.lt-dot').className = 'lt-dot' + DOT_CLASS[waiting ? 'waiting' : 'unread'];
      edge.querySelector('.lt-edge-count').textContent = nodes.length > 1 ? String(nodes.length) : '';
      var where = side === 'left' ? '左边' : '右边';
      edge.title = where + '还有 ' + (waiting ? waiting + ' 个项目在等你选择' : '')
        + (waiting && nodes.length > waiting ? '、' : '') + (nodes.length > waiting ? (nodes.length - waiting) + ' 个项目有新消息' : '')
        + '，点一下滚过去';
      edge.setAttribute('aria-label', edge.title);
    });
  }

  function scrollToHiddenAlert(side) {
    var list = document.querySelector('#local-tabs .lt-list');
    var nodes = list ? hiddenAlerts(list)[side] : [];
    var waiting = nodes.filter(function (node) { return node.getAttribute('data-alert') === 'waiting'; });
    var target = waiting[0] || nodes[0];
    if (target) { target.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' }); }
  }

  function refreshTabs() {
    if (document.hidden) { return; }
    if (tabs.busy) { tabs.again = true; return; }
    if (!authToken()) {
      tabs.loggedIn = false;
      renderTabs();
      return;
    }
    tabs.busy = true;
    api('/__local/tabs').then(function (result) {
      if (result.status === 401) {
        tabs.loggedIn = false;
      } else if (result.ok && result.body && Array.isArray(result.body.tabs)) {
        tabs.loggedIn = true;
        // 正看着的标签在别的设备上被关掉了：不留在已经结束的终端上，切到同一个项目的别的会话（没有就回主页）
        var viewing = home.open ? null : pageTabKey();
        var viewed = viewing && !tabs.closing[viewing] && tabs.server.find(function (tab) { return tab.key === viewing; });
        acceptServerTabs(result.body.tabs, result.body.now);
        if (viewed && !result.body.tabs.some(function (tab) { return tab.key === viewing; })) { closedElsewhere(viewed); }
        tabs.background = Array.isArray(result.body.background) ? result.body.background : []; // 老 launcher 没有
        tabs.closed = result.body.closed && typeof result.body.closed === 'object' ? result.body.closed : {};
        settlePending();
        updateSeen();
        handleForks(result.body.forks);
        acceptProposals(result.body.proposals);
        handleRequests(result.body.requests);
        prefetchTrees();
      }
      renderTabs();
      renderSessions();
      renderHomeParts();
    }).finally(function () {
      tabs.busy = false;
      if (tabs.again) { tabs.again = false; refreshTabs(); }
    });
  }

  // 标签里执行 /fork 后，服务器报上来分支（见 fork-watch.mjs）。正看着原对话的页面给分支开一个会话并切过去；
  // 原对话继续运行，在侧边栏的会话列表里切回去。每个分支只处理一次（刷新页面也不重复），页面打开以前的 /fork 不管。
  var PAGE_STARTED = Date.now();
  var handledForks = {};
  try { JSON.parse(sessionStorage.getItem('local-handled-forks') || '[]').forEach(function (id) { handledForks[id] = true; }); } catch (e) { /* 无痕模式等 */ }

  function handleForks(list) {
    (list || []).forEach(function (fork) {
      if (!fork || !fork.id || handledForks[fork.id]) { return; }
      handledForks[fork.id] = true;
      try { sessionStorage.setItem('local-handled-forks', JSON.stringify(Object.keys(handledForks).slice(-50))); } catch (e) { /* 忽略 */ }
      if (fork.ageMs > Date.now() - PAGE_STARTED + 5000) { return; }
      if (home.open || !fork.sessionId || pageTabKey() !== fork.fromKey) { return; }
      openSession(fork.sessionId, { title: fork.title, projectId: fork.projectId, projectName: fork.projectName });
      toast('已切到分支，原对话还在侧边栏的“会话”里');
    });
  }

  // ---------- Claude 提议的新会话 ----------
  // 会话里的 Claude 觉得有事该单独开一个会话时，用 open_session 工具交来提议（见 session-tool.mjs），在右上角弹出来。
  // 点“打开”才启动，在后台开始，不离开正在看的会话。要启动的内容全文显示，点之前看得到它会做什么。
  var proposals = { list: [], done: {}, signature: '' };

  function acceptProposals(list) {
    proposals.list = (Array.isArray(list) ? list : []).filter(function (item) { return item && item.id && !proposals.done[item.id]; });
    renderProposals();
  }

  function decideProposal(item, action) {
    // 处理完一张，下一张会补到同一个位置：刚画出来的不接受点击，免得双击把下一个也打开
    if (Date.now() - proposals.renderedAt < 600) { return; }
    proposals.done[item.id] = true;
    acceptProposals(proposals.list);
    send('POST', '/__local/proposals/' + action, {
      id: item.id, colorScheme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
    }).then(function (result) {
      if (!result.ok && result.status !== 404) { delete proposals.done[item.id]; }
      if (!result.ok) { toast(errorText(result, '操作失败')); }
      else if (action === 'open') { toast('已打开“' + item.title + '”，在侧边栏的“会话”里'); }
      refreshTabs();
    });
  }

  function renderProposals() {
    var slot = document.getElementById('local-proposals');
    var list = tabs.loggedIn ? proposals.list : [];
    if (!list.length) {
      if (slot) { slot.remove(); }
      proposals.signature = '';
      return;
    }
    var signature = JSON.stringify(list.map(function (item) { return item.id; }));
    if (slot && signature === proposals.signature) { return; } // 不重画，免得打断阅读和点击
    proposals.signature = signature;
    proposals.renderedAt = Date.now();
    if (!slot) {
      slot = el('section', { id: 'local-proposals', 'aria-label': 'Claude 提议的新会话', 'aria-live': 'polite' });
      document.body.appendChild(slot);
    }
    slot.replaceChildren.apply(slot, list.map(function (item) {
      return el('div', { class: 'lp-card' }, [
        el('div', { class: 'lp-from', text: item.projectName + ' · ' + (item.from || '一个会话') + ' 想开一个新会话' }),
        el('div', { class: 'lp-title', text: item.title }),
        el('div', { class: 'lp-prompt', tabindex: '0', text: item.prompt }),
        el('div', { class: 'lp-actions' }, [
          btn('打开', { cls: 'primary small', title: '在后台启动这个会话', onclick: function () { decideProposal(item, 'open'); } }),
          btn('忽略', { cls: 'small', onclick: function () { decideProposal(item, 'dismiss'); } }),
        ]),
      ]);
    }));
  }

  // 这条会话正在哪个标签里运行（没有就是 null）。
  function tabOf(sessionId) {
    return allTabs().find(function (tab) { return tab.sessionId === String(sessionId); }) || null;
  }

  // ================= 主页 =================

  var home = {
    open: false, view: 'recent', query: '', projects: null, opened: null, archived: null, failed: false,
    selectedId: null, sessions: {}, renaming: null, tabsSignature: '',
  };

  // 主页的地址是 /（带 localHome 标记，浏览器后退前进时据此开关主页）。主页开着时 Shell 不连接，
  // 见 ui.js 的 setHomeMode；刷新主页也就不会在后面打开地址里原来的对话。
  function openHome() {
    if (!tabs.loggedIn || home.open) { return; }
    markSeen(pageTabKey()); // 离开它之前看到的都算看过
    home.returnKey = activeTabKey() || tabs.lastActiveKey || null;
    home.open = true;
    L.setHomeMode(true);
    if (window.location.pathname !== '/') { L.navigateTo('/', { localHome: true }); }
    closeFilesDrawer();
    buildHome();
    loadHome();
    renderTabs();
    syncFiles();
  }

  function closeHome() {
    if (!home.open) { return; }
    home.open = false;
    home.renaming = null;
    L.setHomeMode(false);
    var node = document.getElementById('local-home');
    if (node) { node.remove(); }
    tabs.signature = '';
    renderTabs();
    syncFiles();
  }

  // 离开主页回到打开主页前看着的那个标签（地址也换回它的）。那个标签已经关了就留在主页。
  function returnTab() {
    return home.returnKey ? allTabs().find(function (tab) { return tab.key === home.returnKey; }) || null : null;
  }

  function leaveHome() {
    var tab = returnTab();
    if (tab) { activateTab(tab); }
  }

  function toggleHome() {
    if (!home.open) { openHome(); } else { leaveHome(); }
  }

  function sortedProjects() {
    function last(project) {
      var latest = L.latestSessionOf(project);
      return latest ? L.timeOf(latest.lastActivity) : 0;
    }
    return (home.projects || []).slice().sort(function (a, b) { return last(b) - last(a); });
  }

  function loadHome() {
    loadProjects();
    loadSaved();
    loadGroups();
    loadRecent();
    if (phoneHome() && home.chats) { loadChats(); }
    if (home.view === 'archived') { loadArchived(); }
  }

  function loadProjects() {
    api('/api/projects?skipSync=1&sessionsLimit=1').then(function (result) {
      if (!result.ok) {
        home.failed = true;
      } else {
        home.failed = false;
        var list = unwrap(result.body);
        home.projects = Array.isArray(list) ? list : (list && list.projects) || [];
        // 抽屉里的项目没了（归档了、被删了）就关掉抽屉
        var known = home.projects.some(function (item) { return item.projectId === home.selectedId; });
        if (!known) { home.selectedId = null; }
        if (home.selectedId) { loadSessions(home.selectedId, false); }
      }
      renderHomeBody();
    });
  }

  function loadRecent() {
    api('/__local/recent-projects').then(function (result) {
      if (result.ok && result.body && result.body.opened && typeof result.body.opened === 'object') {
        home.opened = { times: result.body.opened };
      } else if (!home.opened) {
        home.opened = { times: {}, failed: true };
      }
      if (home.view === 'recent') { renderHomeBody(); }
    });
  }

  function loadArchived() {
    Promise.all([api('/api/projects/archived'), api('/api/providers/sessions/archived')]).then(function (results) {
      var projects = unwrap(results[0].body);
      var sessions = unwrap(results[1].body);
      home.archived = {
        failed: !results[0].ok || !results[1].ok,
        projects: (projects && projects.projects) || [],
        sessions: (sessions && sessions.sessions) || [],
      };
      if (home.view === 'archived') { renderHomeBody(); }
    });
  }

  function loadSessions(projectId, more) {
    var state = home.sessions[projectId] || (home.sessions[projectId] = { items: [], total: 0, hasMore: false, loading: false });
    if (state.loading) { return; }
    state.loading = true;
    var offset = more ? state.items.length : 0;
    api('/api/projects/' + enc(projectId) + '/sessions?limit=30&offset=' + offset).then(function (result) {
      state.loading = false;
      if (result.ok) {
        var data = unwrap(result.body) || {};
        var items = data.sessions || [];
        state.items = more ? state.items.concat(items) : items;
        state.hasMore = Boolean(data.sessionMeta && data.sessionMeta.hasMore);
        state.total = (data.sessionMeta && data.sessionMeta.total) || state.items.length;
        state.error = null;
      } else {
        state.error = errorText(result, '读取会话失败');
      }
      renderHistory();
      renderHomeBody();
    });
  }

  // 改完以后：提示、让主程序也刷新、重新读主页数据。
  function mutate(request, doneText, after) {
    request.then(function (result) {
      if (!result.ok) { toast(errorText(result, '操作失败')); return; }
      if (doneText) { toast(doneText); }
      refreshApp();
      (after || loadHome)();
    });
  }

  function reloadSelected() {
    loadProjects();
    loadRecent();
  }

  var actions = {
    toggleStar: function (project) {
      mutate(send('POST', '/api/projects/' + enc(project.projectId) + '/toggle-star'), null, loadProjects);
    },
    renameProject: function (projectId, name) {
      mutate(send('PUT', '/api/projects/' + enc(projectId) + '/rename', { displayName: name }), '已重命名', reloadSelected);
    },
    archiveProject: function (projectId) {
      mutate(send('DELETE', '/api/projects/' + enc(projectId)), '项目已归档，可在“已归档”里恢复', function () {
        home.selectedId = null;
        reloadSelected();
      });
    },
    restoreProject: function (projectId) {
      mutate(send('POST', '/api/projects/' + enc(projectId) + '/restore'), '项目已恢复', function () { loadArchived(); loadProjects(); });
    },
    deleteProjectForever: function (projectId) {
      mutate(send('DELETE', '/api/projects/' + enc(projectId) + '?force=true'), '项目已永久删除', loadArchived);
    },
    renameSession: function (sessionId, summary) {
      mutate(send('PUT', '/api/providers/sessions/' + enc(sessionId), { summary: summary }), '已重命名', function () {
        if (home.selectedId) { loadSessions(home.selectedId, false); }
        loadRecent();
        refreshTabs();
      });
    },
    archiveSession: function (sessionId) {
      mutate(send('DELETE', '/api/providers/sessions/' + enc(sessionId)), '会话已归档，可在“已归档”里恢复', function () {
        if (home.selectedId) { loadSessions(home.selectedId, false); }
        reloadSelected();
      });
    },
    restoreSession: function (sessionId) {
      mutate(send('POST', '/api/providers/sessions/' + enc(sessionId) + '/restore'), '会话已恢复', function () { loadArchived(); reloadSelected(); });
    },
    deleteSessionForever: function (sessionId) {
      mutate(send('DELETE', '/api/providers/sessions/' + enc(sessionId) + '?force=true'), '会话已永久删除', loadArchived);
    },
  };

  // ----- 手机上的主页 -----
  // 和电脑版分开做：电脑上是一整页卡片，手机上是两页列表（对话 / 项目），加一个贴在底部、拇指够得着的输入框。
  // 项目详情、已归档、标签组、整理分类和电脑版共用同一份代码。home.view：recent 对话、projects 项目、archived 已归档。
  var PHONE_PROJECT = 'local-phone-project'; // 上次在哪个项目里开的新对话（空：快速对话）
  var RECENT_PAGE = 20;
  home.chats = null; // { items, hasMore, loading, failed }

  function phoneHome() {
    var node = document.getElementById('local-home');
    return node && node.classList.contains('lm') ? node : null;
  }

  function loadChats(more) {
    var old = home.chats;
    if (old && old.loading) { return; }
    var count = more && old ? old.items.length : 0;
    home.chats = { items: old ? old.items : [], hasMore: Boolean(old && old.hasMore), loading: true, first: !old };
    // 刷新时连已经翻出来的一起读，列表不会缩回去
    var limit = more ? RECENT_PAGE : Math.max(RECENT_PAGE, old ? Math.min(old.items.length, 100) : 0);
    api('/api/providers/sessions/recent?limit=' + limit + '&offset=' + count).then(function (result) {
      var data = result.ok && unwrap(result.body);
      var items = (data && data.conversations) || [];
      if (!data) { home.chats = { items: old ? old.items : [], hasMore: false, failed: true }; }
      else { home.chats = { items: more ? old.items.concat(items) : items, hasMore: Boolean(data.hasMore) }; }
      if (phoneHome()) { renderHomeBody(); }
    });
  }

  function buildPhoneHome() {
    var tabsNav = el('nav', { class: 'lm-seg', role: 'tablist' }, [['recent', '对话'], ['projects', '项目']].map(function (view) {
      return el('button', { type: 'button', role: 'tab', 'data-view': view[0], text: view[1], onclick: function () { setPhoneView(view[0]); } });
    }));
    var node = el('div', { id: 'local-home', class: 'lm', role: 'region', 'aria-label': '主页' }, [
      el('div', { class: 'lm-scroll' }, [
        el('header', { class: 'lm-head' }, [
          el('div', { class: 'lm-hello' }, [el('h1'), el('p')]),
          el('button', { type: 'button', class: 'lm-round', 'aria-label': '更多', onclick: phoneMenu }, [icon('more')]),
        ]),
        tabsNav,
        el('div', { class: 'lm-body' }),
      ]),
      phoneComposer(),
      el('div', { class: 'lh-drawer-slot' }),
    ]);
    document.body.appendChild(node);
    if (home.view === 'archived') { home.view = 'recent'; }
    loadChats();
    renderHomeParts();
    renderHomeBody();
  }

  function setPhoneView(view) {
    home.view = view;
    home.query = '';
    home.renaming = null;
    home.manage = false;
    if (view === 'archived') { loadArchived(); } else if (view === 'recent') { loadChats(); } else { loadProjects(); }
    renderHomeBody();
    phoneHome().querySelector('.lm-scroll').scrollTop = 0;
  }

  function phoneMenu() {
    openSheet({
      title: '更多',
      render: function (close) {
        function item(iconName, label, sub, action) {
          return el('button', { type: 'button', class: 'l-sw-row', onclick: function () { close(); action(); } }, [
            icon(iconName), el('span', { class: 'l-sw-main' }, [el('span', { class: 'l-sw-title', text: label }), sub ? el('span', { class: 'l-sw-sub', text: sub }) : null]),
          ]);
        }
        return [
          item('plus', '新建项目', null, createProject),
          currentTabList().length ? item('star', '把开着的对话存成一组', '以后点一下全部恢复', function () { if (home.view !== 'recent') { setPhoneView('recent'); } startNaming(); }) : null,
          groupsReady() ? item('folder', '整理项目分类', null, function () { setPhoneView('projects'); home.manage = true; renderHomeBody(); }) : null,
          item('archive', '已归档', null, function () { setPhoneView('archived'); }),
          item('refresh', '刷新', null, function () { loadHome(); refreshTabs(); }),
          // 安装包和这个网页是同一个地址，在 Hub 里直接输网址只会切回这个标签，所以这里给个入口
          /Android/.test(navigator.userAgent) ? item('download', '下载安卓 Hub', '最新的安装包，存到“下载/Hub”，点开就能装', function () {
            var link = el('a', { href: '/__local/hub-app/hub.apk', download: 'hub.apk' });
            document.body.appendChild(link);
            link.click();
            link.remove();
          }) : null,
          item('settings', '设置', null, openSettings),
        ];
      },
    });
  }

  function renderPhoneHead() {
    var node = phoneHome();
    var hour = new Date().getHours();
    var count = { waiting: 0, unread: 0, busy: 0 };
    allTabs().forEach(function (tab) { var state = dotState(tab); if (state in count) { count[state] += 1; } });
    var parts = [count.waiting ? count.waiting + ' 个在等你' : '', count.unread ? count.unread + ' 个有新消息' : '', count.busy ? count.busy + ' 个正在做' : ''].filter(Boolean);
    node.querySelector('.lm-hello h1').textContent = hour < 5 ? '夜深了' : hour < 11 ? '早上好' : hour < 13 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
    node.querySelector('.lm-hello p').textContent = parts.join('，') || (allTabs().length ? allTabs().length + ' 个对话开着，都空闲' : '没有开着的对话');
    node.querySelector('.lm-hello p').classList.toggle('waiting', count.waiting > 0);
    node.querySelectorAll('.lm-seg button').forEach(function (button) {
      var active = button.getAttribute('data-view') === home.view;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
    });
  }

  function phoneSection(title, count, children, action) {
    return el('section', { class: 'lm-sec' }, [
      el('div', { class: 'lm-sec-head' }, [el('h2', { text: title }), count ? el('span', { class: 'lm-count', text: String(count) }) : null, action || null]),
      el('div', { class: 'lm-list' }, children),
    ]);
  }

  // 整行可点，右边可以再放一个按钮（所以行本身不是 button）
  function phoneRow(opts) {
    return el('div', { class: 'lm-row' + (opts.cls ? ' ' + opts.cls : ''), 'data-project': opts.project || null }, [
      el('button', { type: 'button', class: 'lm-go', onclick: opts.onclick }, [
        opts.lead || null,
        el('span', { class: 'lm-text' }, [el('span', { class: 'lm-title', text: opts.title }), el('span', { class: 'lm-sub', text: opts.sub })]),
      ]),
      opts.action || null,
    ]);
  }

  function renderPhoneChats() {
    var rank = { waiting: 0, unread: 1, busy: 2, pending: 3, idle: 4 };
    var open = allTabs().slice().sort(function (a, b) { return rank[dotState(a)] - rank[dotState(b)] || (b.statusAt || 0) - (a.statusAt || 0); });
    var chats = home.chats || { items: [], loading: true };
    var recent = chats.items.filter(function (item) { return !open.some(function (tab) { return tabHasSession(tab, item.sessionId); }); });
    var note = chats.failed ? '读取最近的对话失败，点右上角“更多”里的刷新再试' : chats.loading && !recent.length ? '加载中…' : recent.length ? '' : '没有更早的对话';
    return [
      open.length ? phoneSection('开着的', open.length, open.map(function (tab) {
        return phoneRow({
          cls: dotState(tab), lead: tabDot(tab), title: tabLabel(tab),
          sub: [tab.projectName || projectLabel(tab.projectPath), dotText(tab)].filter(Boolean).join(' · '),
          onclick: function () { activateTab(tab); },
          action: tab.pending ? null : dangerBtn('', '结束?', { icon: 'close', title: '结束这个对话', cls: 'lm-x' }, function () { closeTab(tab); }),
        });
      })) : null,
      el('div', { class: 'lh-saved' }),
      phoneSection('最近', 0, note ? [el('p', { class: 'lm-note', text: note })] : recent.map(function (item) {
        return phoneRow({
          title: sessionTitle(item), sub: [item.projectDisplayName, ago(item.lastActivity)].filter(Boolean).join(' · '),
          onclick: function () { openSession(item.sessionId, { title: sessionTitle(item), projectId: item.projectId, projectName: item.projectDisplayName }); },
        });
      }).concat(chats.hasMore ? [el('button', { type: 'button', class: 'lm-more', text: chats.loading ? '加载中…' : '更早的对话', onclick: function () { loadChats(true); renderHomeBody(); } })] : [])),
    ];
  }

  function renderPhoneProjects() {
    if (home.failed) { return [el('p', { class: 'lm-note', text: '读取项目失败，点右上角“更多”里的刷新再试' })]; }
    if (!home.projects) { return [el('p', { class: 'lm-note', text: '加载中…' })]; }
    var groups = groupList();
    var filter = currentFilter();
    var counts = { all: 0, starred: 0, none: 0 };
    var all = sortedProjects().sort(function (a, b) { return (b.isStarred ? 1 : 0) - (a.isStarred ? 1 : 0); });
    all.forEach(function (project) {
      var id = groupOf(project) || 'none';
      counts.all += 1;
      counts[id] = (counts[id] || 0) + 1;
      if (project.isStarred) { counts.starred += 1; }
    });
    var shown = all.filter(function (project) {
      return (filter === 'all' || (filter === 'starred' ? project.isStarred : (groupOf(project) || 'none') === filter));
    });
    var bar = groups.length || counts.starred ? renderFilterBar(groups, counts, filter) : null;
    if (bar) { bar.querySelector('.lh-manage-toggle').remove(); }
    return [
      bar,
      home.manage ? el('div', {}, [renderManage(groups, counts), btn('整理好了', { cls: 'primary lm-done', onclick: function () { home.manage = false; home.renaming = null; renderHomeBody(); } })]) : null,
      el('div', { class: 'lm-list' }, shown.length ? shown.map(function (project) {
        var running = allTabs().filter(function (tab) { return tab.projectId === project.projectId; });
        var latest = L.latestSessionOf(project);
        return phoneRow({
          project: project.projectId,
          lead: el('span', { class: 'lm-folder' }, [icon(project.isStarred ? 'star' : 'folder'), running.length ? el('span', { class: 'lt-dot' + DOT_CLASS[projectRunState(running)] }) : null]),
          title: project.displayName || shortPath(project.fullPath),
          sub: latest ? ago(latest.lastActivity) + ' · ' + sessionTitle(latest) : '还没有对话',
          onclick: function () { openDrawer(project.projectId); },
          action: btn('', { icon: 'plus', title: '在“' + (project.displayName || '') + '”里开新对话', cls: 'lm-x', onclick: function () { newSession(project.projectId); } }),
        });
      }) : [el('p', { class: 'lm-note', text: home.projects.length ? '这里还没有项目' : '还没有项目，点右上角“更多”新建' })]),
    ];
  }

  function renderPhoneBody() {
    var body = phoneHome().querySelector('.lm-body');
    renderPhoneHead();
    if (home.naming && body.querySelector('.lh-saved-new')) { renderDrawer(); return; } // 正在输标签组的名字，别把输入框换掉
    var content = home.view === 'archived'
      ? [el('button', { type: 'button', class: 'lm-back', onclick: function () { setPhoneView('projects'); } }, [icon('back'), el('span', { text: '已归档' })]), renderArchivedView()]
      : home.view === 'projects' ? renderPhoneProjects() : renderPhoneChats();
    body.replaceChildren.apply(body, content.filter(Boolean));
    if (home.view === 'recent') { renderSaved(true); }
    renderDrawer();
    var input = body.querySelector('.lh-rename-input') || document.querySelector('#local-home .lh-drawer .lh-rename-input');
    if (input && document.activeElement !== input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  }

  // 底部的输入框：写一句就开新对话。左边选在哪个项目里，默认是“快速对话”
  function phoneComposer() {
    var chosen = pref(PHONE_PROJECT, null); // { projectId, fullPath, name }
    var quick = quickChatBox(function () { return chosen; });
    quick.input.setAttribute('placeholder', '开始新对话…');
    var name = el('span');
    var where = el('button', { type: 'button', class: 'lm-where', onclick: function () {
      openSheet({
        title: '在哪里开新对话',
        render: function (close) {
          function row(project, label, sub) {
            var active = project ? chosen && chosen.projectId === project.projectId : !chosen;
            return el('button', { type: 'button', class: 'l-sw-row' + (active ? ' active' : ''), onclick: function () {
              chosen = project ? { projectId: project.projectId, fullPath: project.fullPath, name: label } : null;
              savePref(PHONE_PROJECT, chosen);
              sync();
              close();
            } }, [icon(project ? 'folder' : 'chat'), el('span', { class: 'l-sw-main' }, [el('span', { class: 'l-sw-title', text: label }), el('span', { class: 'l-sw-sub', text: sub })])]);
          }
          return [row(null, QUICK_CHAT_NAME, '随便问问，不属于哪个项目')].concat(sortedProjects().filter(function (project) { return project.displayName !== QUICK_CHAT_NAME; }).map(function (project) {
            return row(project, project.displayName || shortPath(project.fullPath), shortPath(project.fullPath));
          }));
        },
      });
    } }, [icon('folder'), name, icon('chevron', 'lm-where-arrow')]);
    function sync() { name.textContent = chosen ? chosen.name : QUICK_CHAT_NAME; where.setAttribute('aria-label', '在“' + name.textContent + '”里开新对话，点一下换项目'); }
    sync();
    quick.node.removeAttribute('title');
    quick.node.insertBefore(where, quick.node.lastElementChild);
    return el('div', { class: 'lm-dock' }, [quick.node]);
  }

  function buildHome() {
    if (document.getElementById('local-home')) { return; }
    home.tabsSignature = ''; // 主页是重新建的，“正在运行的 Shell”要重新画（以前第二次打开主页时这一栏是空的）
    if (isMobile()) { buildPhoneHome(); return; }
    var search = el('input', {
      type: 'search', class: 'lh-search', placeholder: '搜索项目、路径或会话标题', 'aria-label': '搜索',
      oninput: function () { home.query = search.value.trim().toLowerCase(); renderHomeBody(); },
    });
    search.value = home.query;
    var quick = quickChatBox();
    var node = el('div', { id: 'local-home', role: 'region', 'aria-label': '主页' }, [
      el('div', { class: 'lh-inner' }, [
        el('header', { class: 'lh-header' }, [
          el('h1', { text: '主页' }),
          quick.node,
          el('div', { class: 'lh-header-actions' }, [
            btn('新建项目', { icon: 'plus', cls: 'primary', onclick: createProject }),
            btn('', { icon: 'settings', title: '设置', onclick: openSettings }),
            btn('', { icon: 'refresh', title: '刷新', onclick: function () { loadHome(); refreshTabs(); } }),
          ]),
        ]),
        el('div', { class: 'lh-shells' }),
        el('div', { class: 'lh-saved' }),
        // 搜索框放在视图标签那一行右边：它筛的就是下面的项目和会话
        el('div', { class: 'lh-views-bar' }, [el('nav', { class: 'lh-views', role: 'tablist' }), search]),
        el('div', { class: 'lh-body' }),
      ]),
      el('div', { class: 'lh-drawer-slot' }),
    ]);
    document.body.appendChild(node);
    if (!isMobile()) { quick.input.focus(); }
    renderHomeParts();
    renderHomeBody();
  }

  // 标签变化时更新主页上和运行状态有关的部分。正在重命名时不重画，免得打断输入。
  // 拖卡片的时候也不重画（拖着的卡片会被换掉），放下后 endDrag 再补。
  function renderHomeParts(force) {
    if (!home.open || !document.getElementById('local-home')) { return; }
    var signature = JSON.stringify([tabs.closed, allTabs().map(function (tab) { return [tab.key, tab.sessionId, tab.title, dotState(tab)]; })]);
    if (signature === home.tabsSignature && !force) { return; }
    home.tabsSignature = signature;
    if (phoneHome()) { if (!home.renaming) { renderPhoneBody(); } return; }
    renderShells();
    if (!home.renaming && !home.naming) { renderSaved(); } // 哪些会话开着变了；正在输名字时不重画
    if (!home.renaming && !home.dragging) { renderHomeBody(); }
  }

  function renderShells() {
    var slot = document.querySelector('#local-home .lh-shells');
    if (!slot) { return; }
    var list = allTabs();
    if (!list.length) { slot.replaceChildren(); return; }
    var savable = currentTabList().length > 0;
    slot.replaceChildren(
      el('h2', { class: 'lh-h2' }, ['正在运行的 Shell', el('span', { class: 'lh-count', text: String(list.length) }),
        savable ? btn('保存为标签组', { icon: 'star', cls: 'small lh-save-tabs', title: '把现在开着的会话存成一组，以后点一下全部恢复', onclick: startNaming }) : null]),
      el('div', { class: 'lh-chips' }, list.map(function (tab) {
        return el('div', {
          class: 'lh-chip', role: 'button', tabindex: '0', title: shortPath(tab.projectPath),
          onclick: function () { activateTab(tab); },
          onkeydown: function (event) { if (event.key === 'Enter') { activateTab(tab); } },
        }, [
          tabDot(tab),
          el('div', { class: 'lh-chip-main' }, [
            el('div', { class: 'lh-chip-title', text: tabLabel(tab) }),
            el('div', { class: 'lh-sub', text: (tab.projectName || '') + ' · ' + dotText(tab) }),
          ]),
          IS_LOCAL && tab.sessionId && !tab.pending
            ? btn('', { icon: 'terminal', title: '在终端窗口打开', onclick: function () { openInTerminalWindow(tab.sessionId); } }) : null,
          tab.pending ? null : dangerBtn('', '结束?', { icon: 'close', title: '结束这个终端' }, function () { closeTab(tab); }),
        ]);
      })),
    );
  }

  function renderViews() {
    var nav = document.querySelector('#local-home .lh-views');
    if (!nav) { return; }
    var views = [['projects', '项目'], ['recent', '最近项目'], ['archived', '已归档']];
    nav.replaceChildren.apply(nav, views.map(function (view) {
      var active = home.view === view[0];
      return el('button', {
        type: 'button', role: 'tab', class: 'lh-view' + (active ? ' active' : ''), 'aria-selected': active ? 'true' : 'false',
        text: view[1],
        onclick: function () {
          home.view = view[0];
          home.renaming = null;
          home.menu = null;
          if (view[0] === 'archived') { loadArchived(); }
          if (view[0] === 'recent') { loadRecent(); loadProjects(); }
          renderHomeBody();
        },
      });
    }));
  }

  function renderHomeBody() {
    if (phoneHome()) { renderPhoneBody(); return; }
    var body = document.querySelector('#local-home .lh-body');
    if (!body) { return; }
    renderSaved(); // 重命名标签组也走 renameField，它在这里重画
    renderViews();
    var content;
    if (home.view === 'recent') { content = renderRecentView(); }
    else if (home.view === 'archived') { content = renderArchivedView(); }
    else { content = renderProjectsView(); }
    body.replaceChildren(content);
    renderDrawer();
    var input = document.querySelector('#local-home .lh-rename-input');
    if (input && document.activeElement !== input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }

  function empty(text) {
    return el('p', { class: 'lh-empty', text: text });
  }

  // 行内重命名：回车保存，Esc 取消。
  function renameField(kind, id, current, save) {
    if (!home.renaming || home.renaming.kind !== kind || home.renaming.id !== id) { return null; }
    var input = el('input', {
      class: 'lh-rename-input', type: 'text', 'aria-label': '新名称',
      oninput: function () { home.renaming.draft = input.value; },
      onkeydown: function (event) {
        if (event.key === 'Enter') { commit(); }
        if (event.key === 'Escape') { event.stopPropagation(); cancel(); }
      },
      onclick: function (event) { event.stopPropagation(); },
    });
    input.value = home.renaming.draft != null ? home.renaming.draft : current;
    function cancel() { home.renaming = null; renderHomeBody(); }
    function commit() {
      var value = input.value.trim();
      home.renaming = null;
      if (value && value !== current) { save(value); } else { renderHomeBody(); }
    }
    return el('div', { class: 'lh-rename' }, [
      input,
      btn('保存', { cls: 'primary small', onclick: commit }),
      btn('取消', { cls: 'small', onclick: cancel }),
    ]);
  }

  function startRename(kind, id, current) {
    home.renaming = { kind: kind, id: id, draft: current };
    renderHomeBody();
  }

  // ----- 保存的标签组：把开着的全部标签（可以跨项目）存成一组，以后点一下全部恢复 -----
  // 存在服务器上（launcher 的 /__local/groups，见 saved-groups.mjs）。恢复时已经开着的会话跳过，组一直留着，删了才没有。

  home.saved = null; // [{ id, name, savedAt, active, sessions: [{ sessionId, projectPath, title }] }]
  home.naming = null; // 正在给新标签组起名字：{ draft }

  function loadSaved() {
    api('/__local/groups').then(function (result) {
      if (result.ok && result.body && Array.isArray(result.body.groups)) { home.saved = result.body.groups; }
      renderSaved(true);
    });
  }

  // 能保存的标签：按标签栏的顺序（项目内按侧边栏顺序，父会话在前），只要有会话 ID 的。
  function currentTabList() {
    var list = [];
    projectTabs().forEach(function (group) {
      sessionOrder(group).forEach(function (row) {
        if (!row.tab.background && !row.tab.pending && row.tab.sessionId) { list.push(row.tab); }
      });
    });
    return list;
  }

  function projectByPath(value) {
    return (home.projects || []).find(function (project) { return (project.fullPath || project.path) === value; }) || null;
  }

  function projectLabel(value) {
    var project = projectByPath(value);
    return (project && project.displayName) || String(value || '').split('/').filter(Boolean).pop() || value;
  }

  function defaultGroupName() {
    var names = [];
    currentTabList().forEach(function (tab) {
      var name = tab.projectName || projectLabel(tab.projectPath);
      if (name && names.indexOf(name) < 0) { names.push(name); }
    });
    var now = new Date();
    var stamp = (now.getMonth() + 1) + '月' + now.getDate() + '日 ' + String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    return (names.length ? names.slice(0, 3).join('、') + (names.length > 3 ? ' 等' : '') + ' · ' : '') + stamp;
  }

  function startNaming() {
    if (!currentTabList().length) { toast('没有能保存的会话（还没发过消息的新对话存不了）'); return; }
    home.naming = { draft: defaultGroupName() };
    renderSaved(true);
    var input = document.querySelector('#local-home .lh-saved-new input');
    if (input) { input.focus(); input.select(); }
  }

  function namingForm() {
    if (!home.naming) { return null; }
    var input = el('input', {
      class: 'lh-rename-input', type: 'text', 'aria-label': '标签组名称', placeholder: '标签组名称',
      oninput: function () { home.naming.draft = input.value; },
      onkeydown: function (event) {
        if (event.key === 'Enter' && !event.isComposing) { commit(); }
        if (event.key === 'Escape') { event.stopPropagation(); cancel(); }
      },
    });
    input.value = home.naming.draft;
    function cancel() { home.naming = null; renderSaved(true); }
    function commit() {
      var name = input.value.trim() || defaultGroupName();
      home.naming = null;
      renderSaved(true);
      saveTabGroup(name, null);
    }
    return el('div', { class: 'lh-rename lh-saved-new' }, [
      input,
      btn('保存', { cls: 'primary small', onclick: commit }),
      btn('取消', { cls: 'small', onclick: cancel }),
    ]);
  }

  // id：覆盖这一组（用现在开着的标签更新它）
  function saveTabGroup(name, id) {
    var list = currentTabList();
    if (!list.length) { toast('没有能保存的会话（还没发过消息的新对话存不了）'); return; }
    send('POST', '/__local/groups/save', {
      id: id, name: name,
      sessions: list.map(function (tab) { return { key: tab.key, parentKey: tab.parentKey || null, title: tabLabel(tab) }; }),
      activeKey: pageTabKey(),
    }).then(function (result) {
      if (!result.ok || !result.body || !result.body.group) {
        toast(result.status === 404 && !id ? '重启 launcher 后才能保存标签组' : errorText(result, '保存失败'));
        return;
      }
      toast((id ? '已更新“' : '已保存“') + result.body.group.name + '”：' + result.body.group.sessions.length + ' 个会话');
      loadSaved();
    });
  }

  function groupSessionOpen(item) {
    return allTabs().some(function (tab) { return tabHasSession(tab, item.sessionId); });
  }

  // 恢复：服务器在后台把没开着的会话一个个 resume，然后打开保存时正看着的那个。
  function restoreTabGroup(group) {
    if (home.restoring) { return; }
    var missing = group.sessions.filter(function (item) { return !groupSessionOpen(item); }).length;
    home.restoring = true;
    if (missing) { toast('正在恢复 ' + missing + ' 个会话…'); }
    send('POST', '/__local/groups/restore', {
      id: group.id, colorScheme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
    }).then(function (result) {
      home.restoring = false;
      var body = (result.ok && result.body) || {};
      if (!result.ok || !body.active) {
        toast(errorText(result, '没能恢复这个标签组'));
        refreshTabs();
        return;
      }
      if (body.failed) { toast(body.failed + ' 个会话没能恢复，可以再点一次恢复'); }
      var item = group.sessions.find(function (entry) { return entry.sessionId === body.active; }) || {};
      var project = projectByPath(item.projectPath);
      openSession(body.active, {
        projectId: project && project.projectId, projectName: project ? project.displayName : projectLabel(item.projectPath), title: item.title,
      });
      refreshTabs();
    });
  }

  function renameTabGroup(group, name) {
    send('POST', '/__local/groups/rename', { id: group.id, name: name }).then(function (result) {
      if (!result.ok) { toast(errorText(result, '重命名失败')); }
      loadSaved();
    });
  }

  function deleteTabGroup(group) {
    send('POST', '/__local/groups/delete', { id: group.id }).then(function (result) {
      if (!result.ok) { toast(errorText(result, '删除失败')); } else { toast('已删除“' + group.name + '”'); }
      loadSaved();
    });
  }

  // force：正在输名字时也重画（开始、取消、保存时）；平时标签一变就会调用，输入框不能被换掉。
  function renderSaved(force) {
    var slot = document.querySelector('#local-home .lh-saved');
    if (!slot || (home.naming && !force && slot.querySelector('.lh-saved-new'))) { return; }
    var list = home.saved || [];
    var naming = namingForm();
    if (!list.length && !naming) { slot.replaceChildren(); return; }
    slot.replaceChildren.apply(slot, [
      el('h2', { class: 'lh-h2' }, ['已保存的标签组', el('span', { class: 'lh-count', text: String(list.length) })]),
      naming,
      list.length ? el('div', { class: 'lh-saved-list' }, list.map(savedGroupCard)) : null,
    ].filter(Boolean));
  }

  function savedGroupCard(group) {
    var projects = [];
    group.sessions.forEach(function (item) {
      var name = projectLabel(item.projectPath);
      if (projects.indexOf(name) < 0) { projects.push(name); }
    });
    var open = group.sessions.filter(groupSessionOpen).length;
    var all = open === group.sessions.length;
    var renaming = renameField('tabgroup', group.id, group.name, function (value) { renameTabGroup(group, value); });
    var shown = group.sessions.slice(0, 6);
    return el('div', { class: 'lh-saved-card' }, [
      el('div', { class: 'lh-saved-head' }, renaming ? [renaming] : [
        el('div', { class: 'lh-saved-name', text: group.name, title: group.name }),
        el('div', { class: 'lh-saved-actions' }, [
          btn(all ? '切过去' : '恢复', {
            icon: 'play', cls: 'primary small', title: all ? '这组会话都开着，切到保存时正看着的那个' : '把这组会话全部恢复（resume）打开',
            onclick: function () { restoreTabGroup(group); },
          }),
          btn('', { icon: 'pencil', title: '重命名', onclick: function () { startRename('tabgroup', group.id, group.name); } }),
          dangerBtn('', '覆盖?', { icon: 'refresh', title: '用现在开着的标签更新这一组' }, function () { saveTabGroup(group.name, group.id); }),
          dangerBtn('', '删除?', { icon: 'close', title: '删除这个标签组（不影响会话本身）' }, function () { deleteTabGroup(group); }),
        ]),
      ]),
      el('div', { class: 'lh-sub', text: group.sessions.length + ' 个会话 · ' + projects.join('、') + ' · 保存于 ' + agoTime(group.savedAt)
        + (open && !all ? ' · ' + open + ' 个已开着' : all ? ' · 都开着' : '') }),
      el('div', { class: 'lh-saved-sessions' }, shown.map(function (item) {
        return el('span', {
          class: 'lh-saved-session' + (groupSessionOpen(item) ? ' open' : ''),
          text: item.title || '未命名会话', title: (item.title || '未命名会话') + ' · ' + shortPath(item.projectPath),
        });
      }).concat(group.sessions.length > shown.length ? [el('span', { class: 'lh-saved-more', text: '等 ' + group.sessions.length + ' 个' })] : [])),
    ]);
  }

  // ----- 项目视图：按分类分组的项目卡片，点卡片从右边滑出项目详情 -----
  //
  // 分类存在服务器上（launcher 的 /__local/project-groups，见 project-groups.mjs），按项目路径记。
  // 折叠了哪些分类、上次看的是哪个筛选只记在本浏览器里。

  var COLLAPSE_PREF = 'local-home-collapsed';
  var FILTER_PREF = 'local-home-filter';
  var DRAG_TYPE = 'application/x-local-project';
  home.collapsed = pref(COLLAPSE_PREF, {});
  home.filter = pref(FILTER_PREF, 'all');
  home.groups = null; // { groups: [{ id, name }], assign: { 项目路径: 分类 ID } }
  home.menu = null; // 打开了“⋯”菜单的项目
  home.manage = false; // 是否展开“整理分类”
  home.autoPlan = null; // 按文件夹自动分组的预览
  home.dragging = false;

  function loadGroups() {
    api('/__local/project-groups').then(function (result) {
      if (result.ok && result.body && Array.isArray(result.body.groups)) {
        home.groups = result.body;
      } else if (!home.groups) {
        home.groups = { groups: [], assign: {}, failed: true };
      }
      renderHomeBody();
    });
  }

  // 改分类：发给服务器，用它返回的最新内容重画。失败就重新读一遍，撤掉页面上先改的。
  function groupOp(op, doneText) {
    return send('POST', '/__local/project-groups', op).then(function (result) {
      if (!result.ok || !result.body || !Array.isArray(result.body.groups)) {
        toast(errorText(result, '保存分类失败'));
        loadGroups();
        return null;
      }
      home.groups = result.body;
      if (doneText) { toast(doneText); }
      renderHomeBody();
      return result.body;
    });
  }

  // 分类读到了（launcher 太旧、没有分类接口时读不到，这时不显示改分类的入口）
  function groupsReady() {
    return Boolean(home.groups && !home.groups.failed);
  }

  function groupList() {
    return (home.groups && home.groups.groups) || [];
  }

  function groupOf(project) {
    var id = home.groups && home.groups.assign[project.fullPath];
    return id && groupList().some(function (group) { return group.id === id; }) ? id : null;
  }

  function groupName(id) {
    var group = groupList().find(function (item) { return item.id === id; });
    return group ? group.name : '';
  }

  function currentFilter() {
    var filter = home.filter;
    if (filter === 'all' || filter === 'starred') { return filter; }
    if (filter === 'none') { return groupList().length ? 'none' : 'all'; }
    return groupList().some(function (group) { return group.id === filter; }) ? filter : 'all';
  }

  function setFilter(filter) {
    home.filter = filter;
    savePref(FILTER_PREF, filter);
    home.menu = null;
    renderHomeBody();
  }

  function assignPath(projectPath, groupId) {
    if (!groupsReady()) { return; }
    var assign = home.groups.assign;
    if ((assign[projectPath] || null) === groupId) { renderHomeBody(); return; }
    if (groupId) { assign[projectPath] = groupId; } else { delete assign[projectPath]; }
    renderHomeBody();
    groupOp({ op: 'assign', paths: [projectPath], id: groupId });
  }

  // 一个圆点代表好几个会话（项目标签、项目卡片）：要你动手的最要紧，其次是没看过的消息，都不能被别的会话的“正在运行”盖住。
  function projectRunState(running) {
    return rankStates(running.map(dotState));
  }

  // 顶部项目标签的圆点：蓝点（新消息）只看主会话，也就是侧边栏里最外层、不是从别的会话 fork 或提议出来的；
  // 子会话之间互发消息很频繁，有新消息只在侧边栏里显示。等你选择（橙点）不管是哪个会话都要提醒。
  function tabBarState(group) {
    return rankStates(sessionOrder(group).map(function (row) {
      var state = dotState(row.tab);
      return state === 'unread' && row.depth > 0 ? 'idle' : state;
    }));
  }

  function rankStates(states) {
    if (states.indexOf('waiting') !== -1) { return 'waiting'; }
    if (states.indexOf('unread') !== -1) { return 'unread'; }
    if (states.indexOf('busy') !== -1) { return 'busy'; }
    if (states.indexOf('pending') !== -1) { return 'pending'; }
    return 'idle';
  }

  function renderProjectsView() {
    if (home.failed) { return empty('读取项目失败，点右上角的刷新重试'); }
    if (!home.projects) { return empty('加载中…'); }
    var query = home.query;
    var groups = groupList();
    var filter = currentFilter();
    var running = {};
    allTabs().forEach(function (tab) {
      if (tab.projectId) { (running[tab.projectId] = running[tab.projectId] || []).push(tab); }
    });
    // 收藏的排在前面，其余按最近活动（sort 是稳定的）
    var found = sortedProjects().filter(function (project) {
      return matches(query, [project.displayName, project.fullPath, groupName(groupOf(project))]);
    }).sort(function (a, b) { return (b.isStarred ? 1 : 0) - (a.isStarred ? 1 : 0); });

    var counts = { all: found.length, starred: 0, none: 0 };
    found.forEach(function (project) {
      if (project.isStarred) { counts.starred += 1; }
      var id = groupOf(project) || 'none';
      counts[id] = (counts[id] || 0) + 1;
    });

    var shown = filter === 'starred' ? found.filter(function (project) { return project.isStarred; }) : found;
    var byGroup = {};
    shown.forEach(function (project) {
      var id = groupOf(project) || '';
      (byGroup[id] = byGroup[id] || []).push(project);
    });
    var sections = groups.map(function (group) { return { id: group.id, name: group.name, items: byGroup[group.id] || [] }; });
    sections.push({ id: '', name: groups.length ? '未分类' : '全部项目', items: byGroup[''] || [] });
    var single = filter !== 'all' && filter !== 'starred';
    if (single) {
      sections = sections.filter(function (section) { return (section.id || 'none') === filter; });
    }
    var narrowing = Boolean(query) || filter === 'starred';
    // 空的分类平时也显示（可以把卡片拖进去），搜索、筛选时隐藏
    sections = sections.filter(function (section) {
      return section.items.length || (single && !query) || (!narrowing && section.id);
    });

    var content;
    if (!home.projects.length) { content = [empty('还没有项目，点右上角新建')]; }
    else if (!shown.length && !sections.length) { content = [empty(query ? '没有匹配的项目' : '这里还没有项目')]; }
    else { content = sections.map(function (section) { return renderSection(section, single, running); }); }

    return el('div', { class: 'lh-projects' }, [
      renderFilterBar(groups, counts, filter),
      home.manage ? renderManage(groups, counts) : null,
    ].concat(content));
  }

  function renderFilterBar(groups, counts, filter) {
    function chip(id, label, iconName) {
      var active = filter === id;
      var node = el('button', {
        type: 'button', class: 'lh-fchip' + (active ? ' active' : ''), 'aria-pressed': active ? 'true' : 'false',
        onclick: function () { setFilter(id); },
      }, [iconName ? icon(iconName) : null, el('span', { class: 'lh-fchip-name', text: label }),
        el('span', { class: 'lh-fcount', text: String(counts[id] || 0) })]);
      if (id !== 'all' && id !== 'starred') { dropTarget(node, id === 'none' ? null : id); }
      return node;
    }
    var chips = [chip('all', '全部'), chip('starred', '收藏', 'star')]
      .concat(groups.map(function (group) { return chip(group.id, group.name); }))
      .concat(groups.length ? [chip('none', '未分类')] : []);
    return el('div', { class: 'lh-filterbar' }, [
      el('div', { class: 'lh-filters', role: 'toolbar', 'aria-label': '按分类筛选' }, chips),
      btn(home.manage ? '完成' : '整理分类', {
        icon: home.manage ? null : 'settings', cls: 'small lh-manage-toggle' + (home.manage ? ' primary' : ''),
        onclick: function () { home.manage = !home.manage; home.autoPlan = null; home.renaming = null; renderHomeBody(); },
      }),
    ]);
  }

  function renderSection(section, single, running) {
    var key = section.id || '_none';
    var collapsed = !single && !home.query && Boolean(home.collapsed[key]);
    var head = el('button', {
      type: 'button', class: 'lh-sec-head', 'aria-expanded': collapsed ? 'false' : 'true',
      onclick: function () {
        if (single) { return; }
        if (collapsed) { delete home.collapsed[key]; } else { home.collapsed[key] = true; }
        savePref(COLLAPSE_PREF, home.collapsed);
        renderHomeBody();
      },
    }, [
      single ? null : icon('chevron', 'lh-sec-caret'),
      el('span', { class: 'lh-sec-name', text: section.name }),
      el('span', { class: 'lh-count', text: String(section.items.length) }),
    ]);
    var body = null;
    if (!collapsed) {
      body = section.items.length
        ? el('div', { class: 'lh-cards' }, section.items.map(function (project) { return projectCard(project, running[project.projectId] || []); }))
        : el('div', { class: 'lh-sec-empty', text: '把项目卡片拖到这里，或者在卡片的“⋯”菜单里选这个分类' });
    }
    var node = el('section', { class: 'lh-sec' + (collapsed ? ' collapsed' : ''), 'aria-label': section.name }, [head, body]);
    dropTarget(node, section.id || null);
    return node;
  }

  // “继续”：关掉时记下了几个会话就恢复几个，没记就继续最近的对话。
  function continueButton(id, small) {
    var closed = closedWorkspace(id);
    var title = !closed ? '继续最近的对话'
      : (closed.count > 1 ? '恢复关闭时开着的 ' + closed.count + ' 个会话' : '继续关闭时开着的对话') + '（' + agoTime(closed.closedAt) + '关闭）';
    var text = closed && closed.count > 1 ? '恢复 ' + closed.count + ' 个会话' : (small ? '继续' : '继续最近的对话');
    return btn(text, { icon: 'play', cls: (small ? 'small ' : '') + 'primary', title: title, onclick: function () { openProject(id); } });
  }

  // opts.opened：“最近项目”里显示上次打开的时间
  function projectCard(project, running, opts) {
    var id = project.projectId;
    var latest = L.latestSessionOf(project);
    var total = project.sessionMeta && typeof project.sessionMeta.total === 'number'
      ? project.sessionMeta.total : (project.sessions || []).length;
    var name = project.displayName || shortPath(project.fullPath);
    var menuOpen = home.menu === id;
    var state = projectRunState(running);
    var card = el('div', {
      class: 'lh-card' + (id === home.selectedId ? ' active' : '') + (menuOpen ? ' menu-open' : ''), 'data-project': id,
      role: 'button', tabindex: '0', title: project.fullPath, 'aria-label': name,
      draggable: menuOpen ? null : 'true',
      onclick: function () { openDrawer(id); },
      onkeydown: function (event) { if (event.key === 'Enter' && event.target === card) { openDrawer(id); } },
      ondragstart: function (event) {
        if (event.target !== card) { return; }
        event.dataTransfer.setData(DRAG_TYPE, project.fullPath);
        event.dataTransfer.effectAllowed = 'move';
        home.dragging = true;
        home.menu = null;
        card.classList.add('dragging');
        document.documentElement.classList.add('local-home-dragging');
      },
    }, [
      el('div', { class: 'lh-card-top' }, [
        el('div', { class: 'lh-card-name' }, [project.isStarred ? icon('star', 'starred') : null, el('span', { text: name })]),
        running.length ? el('span', { class: 'lh-card-run', title: running.length + ' 个 Shell 正在运行' }, [
          el('span', { class: 'lt-dot' + DOT_CLASS[state] }),
          el('span', { text: String(running.length) }),
        ]) : null,
      ]),
      el('div', { class: 'lh-path', text: shortPath(project.fullPath) }),
      el('div', { class: 'lh-card-latest' + (latest ? '' : ' none'), text: latest ? sessionTitle(latest) : '还没有会话' }),
      el('div', { class: 'lh-sub', text: opts && opts.opened
        ? '上次打开：' + agoTime(opts.opened) + ' · ' + total + ' 个会话'
        : total + ' 个会话' + (latest ? ' · ' + ago(latest.lastActivity) : '') }),
      el('div', { class: 'lh-card-actions' }, [
        continueButton(id, true),
        btn('新对话', { icon: 'plus', cls: 'small', onclick: function () { newSession(id); } }),
        el('span', { class: 'lh-spacer' }),
        btn('', {
          icon: 'more', cls: 'lh-card-more', title: '更多操作',
          onclick: function () { home.menu = menuOpen ? null : id; home.renaming = null; renderHomeBody(); },
        }),
      ]),
      menuOpen ? projectMenu(project) : null,
    ]);
    return card;
  }

  function menuItem(label, opts) {
    return el('button', {
      type: 'button', role: opts.check != null ? 'menuitemradio' : 'menuitem', class: 'lh-menu-item',
      'aria-checked': opts.check != null ? String(opts.check) : null,
      onclick: function (event) { event.stopPropagation(); opts.onclick(); },
    }, [opts.check != null ? el('span', { class: 'lh-menu-check', text: opts.check ? '✓' : '' }) : (opts.icon ? icon(opts.icon) : null),
      el('span', { text: label })]);
  }

  function closeMenu() {
    if (!home.menu) { return; }
    home.menu = null;
    if (home.renaming && home.renaming.kind === 'newgroup' && home.renaming.id !== '__manage') { home.renaming = null; }
    var node = document.querySelector('#local-home .lh-menu');
    if (node) {
      var card = node.closest('.lh-card');
      node.remove();
      if (card) { card.classList.remove('menu-open'); card.setAttribute('draggable', 'true'); }
    }
  }

  function projectMenu(project) {
    var id = project.projectId;
    var current = groupOf(project);
    function pick(groupId) { home.menu = null; assignPath(project.fullPath, groupId); }
    var creating = renameField('newgroup', id, '', function (name) {
      home.menu = null;
      groupOp({ op: 'create', name: name, paths: [project.fullPath] }, '已新建分类“' + name + '”');
    });
    if (creating) { creating.querySelector('input').setAttribute('placeholder', '分类名，回车保存'); }
    var archive = dangerBtn('归档', '再点一次归档', { icon: 'archive', cls: 'lh-menu-item', title: '归档项目（可在“已归档”里恢复）' }, function () {
      home.menu = null;
      actions.archiveProject(id);
    });
    archive.setAttribute('role', 'menuitem');
    return el('div', {
      class: 'lh-menu', role: 'menu', 'aria-label': '项目操作',
      onclick: function (event) { event.stopPropagation(); },
      onkeydown: function (event) { if (event.key === 'Enter') { event.stopPropagation(); } },
    }, (groupsReady() ? [el('div', { class: 'lh-menu-label', text: '移到分类' })]
      .concat(groupList().map(function (group) {
        return menuItem(group.name, { check: current === group.id, onclick: function () { pick(group.id); } });
      }))
      .concat([
        menuItem('未分类', { check: !current, onclick: function () { pick(null); } }),
        creating || menuItem('新分类…', { icon: 'plus', onclick: function () { startRename('newgroup', id, ''); } }),
        el('div', { class: 'lh-menu-sep' }),
      ]) : [])
      .concat([
        IS_LOCAL ? menuItem('在 Finder 中打开', { icon: 'reveal', onclick: function () { closeMenu(); openInFinder(id); } }) : null,
        menuItem(project.isStarred ? '取消收藏' : '收藏', { icon: 'star', onclick: function () { home.menu = null; actions.toggleStar(project); } }),
        menuItem('重命名', { icon: 'pencil', onclick: function () {
          home.menu = null;
          openDrawer(id);
          startRename('project', id, project.displayName || '');
        } }),
        archive,
      ]));
  }

  // 拖卡片换分类：分类区域和顶部的分类按钮都能放。
  function dropTarget(node, groupId) {
    function accepts(event) {
      return groupsReady() && event.dataTransfer && dragTypes(event.dataTransfer).indexOf(DRAG_TYPE) !== -1;
    }
    node.addEventListener('dragover', function (event) {
      if (!accepts(event)) { return; }
      event.preventDefault();
      event.stopPropagation(); // 分类按钮在分类区域外面，不会嵌套；这里只是不让外层也亮
      event.dataTransfer.dropEffect = 'move';
      node.classList.add('drop');
    });
    node.addEventListener('dragleave', function (event) {
      if (!event.relatedTarget || !node.contains(event.relatedTarget)) { node.classList.remove('drop'); }
    });
    node.addEventListener('drop', function (event) {
      if (!accepts(event)) { return; }
      event.preventDefault();
      node.classList.remove('drop');
      var projectPath = event.dataTransfer.getData(DRAG_TYPE);
      endDrag();
      if (projectPath) { assignPath(projectPath, groupId); }
    });
  }

  function endDrag() {
    if (!home.dragging) { return; }
    home.dragging = false;
    document.documentElement.classList.remove('local-home-dragging');
    document.querySelectorAll('#local-home .drop, #local-home .dragging').forEach(function (node) {
      node.classList.remove('drop', 'dragging');
    });
    renderHomeParts(true); // 拖的时候没重画的，现在补上
  }

  // ----- 整理分类：新建、改名、排序、删除，按文件夹自动分组 -----

  function renderManage(groups, counts) {
    var rows = groups.map(function (group, index) {
      var rename = renameField('group', group.id, group.name, function (name) { groupOp({ op: 'rename', id: group.id, name: name }); });
      if (rename) { return el('div', { class: 'lh-mrow' }, [rename]); }
      function move(offset) {
        var button = btn('', {
          icon: offset < 0 ? 'up' : 'down', title: offset < 0 ? '上移' : '下移',
          onclick: function () { groupOp({ op: 'move', id: group.id, index: index + offset }); },
        });
        if (index + offset < 0 || index + offset >= groups.length) { button.disabled = true; }
        return button;
      }
      return el('div', { class: 'lh-mrow' }, [
        el('span', { class: 'lh-mrow-name', text: group.name }),
        el('span', { class: 'lh-sub', text: (counts[group.id] || 0) + ' 个项目' }),
        el('span', { class: 'lh-spacer' }),
        move(-1),
        move(1),
        btn('', { icon: 'pencil', title: '重命名', onclick: function () { startRename('group', group.id, group.name); } }),
        dangerBtn('', '删除?', { icon: 'close', title: '删除分类（里面的项目回到“未分类”）' }, function () {
          if (home.filter === group.id) { setFilter('all'); }
          groupOp({ op: 'remove', id: group.id }, '已删除分类“' + group.name + '”，里面的项目回到“未分类”');
        }),
      ]);
    });
    var creating = renameField('newgroup', '__manage', '', function (name) { groupOp({ op: 'create', name: name }, '已新建分类“' + name + '”'); });
    return el('div', { class: 'lh-manage' }, [
      home.groups && home.groups.failed ? el('p', { class: 'lh-sub', text: '读取分类失败。launcher 重启后才有分类功能，或者点右上角的刷新再试。' }) : null,
      rows.length ? el('div', { class: 'lh-mrows' }, rows)
        : groupsReady() ? el('p', { class: 'lh-sub', text: '还没有分类。新建一个，或者按项目所在的文件夹自动分组。' }) : null,
      !groupsReady() ? null : el('div', { class: 'lh-manage-actions' }, [
        creating || btn('新分类', { icon: 'plus', cls: 'small', onclick: function () { startRename('newgroup', '__manage', ''); } }),
        btn('按文件夹自动分组', { icon: 'folder', cls: 'small', onclick: planAuto }),
      ]),
      home.autoPlan ? renderAutoPlan() : null,
    ]);
  }

  function parentOf(fullPath) {
    var trimmed = String(fullPath || '').replace(/\/+$/, '');
    return trimmed.slice(0, trimmed.lastIndexOf('/')) || '/';
  }

  // 还没分类的项目按所在的文件夹归到一起；同一个文件夹下至少两个才建分类。
  // 直接放在用户主目录（或更上层）的不分：那样只会得到一个装着一堆不相干项目的“主目录”。
  function planAuto() {
    var buckets = {};
    (home.projects || []).forEach(function (project) {
      if (groupOf(project)) { return; }
      var parent = parentOf(project.fullPath);
      if (/^\/(?:(?:Users|home)(?:\/[^/]+)?)?$/.test(parent)) { return; }
      (buckets[parent] = buckets[parent] || []).push(project);
    });
    var parents = Object.keys(buckets).filter(function (parent) { return buckets[parent].length >= 2; }).sort();
    var names = {};
    parents.forEach(function (parent) {
      var base = parent.slice(parent.lastIndexOf('/') + 1);
      names[base] = (names[base] || 0) + 1;
    });
    home.autoPlan = parents.map(function (parent) {
      var base = parent.slice(parent.lastIndexOf('/') + 1);
      // 两个文件夹同名时带上上一层
      var name = names[base] > 1 ? parentOf(parent).slice(parentOf(parent).lastIndexOf('/') + 1) + '/' + base : base;
      return {
        name: name.slice(0, 40), parent: parent, on: true,
        paths: buckets[parent].map(function (project) { return project.fullPath; }),
        labels: buckets[parent].map(function (project) { return project.displayName || shortPath(project.fullPath); }),
      };
    });
    if (!home.autoPlan.length) {
      home.autoPlan = null;
      toast('没有能按文件夹归到一起的项目：同一个文件夹下至少要有两个未分类的项目');
      return;
    }
    renderHomeBody();
  }

  function renderAutoPlan() {
    var plan = home.autoPlan;
    var chosen = plan.filter(function (item) { return item.on; });
    return el('div', { class: 'lh-auto' }, [
      el('div', { class: 'lh-auto-title', text: '按文件夹分组（只动还没分类的项目，已有同名分类就放进去）' }),
      el('div', { class: 'lh-auto-rows' }, plan.map(function (item) {
        var box = el('input', { type: 'checkbox', onchange: function () { item.on = box.checked; renderHomeBody(); } });
        box.checked = item.on;
        return el('label', { class: 'lh-auto-row' }, [
          box,
          el('div', { class: 'lh-row-main' }, [
            el('div', {}, [el('strong', { text: item.name }), el('span', { class: 'lh-sub', text: ' · ' + shortPath(item.parent) })]),
            el('div', { class: 'lh-sub', text: item.labels.join('、') }),
          ]),
        ]);
      })),
      el('div', { class: 'lh-manage-actions' }, [
        btn('建 ' + chosen.length + ' 个分类', {
          cls: 'small primary',
          onclick: function () {
            if (!chosen.length) { home.autoPlan = null; renderHomeBody(); return; }
            home.autoPlan = null;
            groupOp({ op: 'auto', groups: chosen.map(function (item) { return { name: item.name, paths: item.paths }; }) },
              '已按文件夹分好 ' + chosen.length + ' 个分类');
          },
        }),
        btn('取消', { cls: 'small', onclick: function () { home.autoPlan = null; renderHomeBody(); } }),
      ]),
    ]);
  }

  // ----- 项目详情抽屉 -----

  function openDrawer(projectId) {
    closeMenu();
    home.selectedId = projectId;
    home.renaming = null;
    loadSessions(projectId, false);
    renderHomeBody();
  }

  function closeDrawer() {
    if (!home.selectedId) { return; }
    var id = home.selectedId;
    home.selectedId = null;
    home.renaming = null;
    renderHomeBody();
    var card = Array.prototype.find.call(document.querySelectorAll('#local-home .lh-card'), function (node) {
      return node.getAttribute('data-project') === id;
    });
    if (card) { card.focus({ preventScroll: true }); }
  }

  function renderDrawer() {
    var slot = document.querySelector('#local-home .lh-drawer-slot');
    if (!slot) { return; }
    var project = home.view !== 'archived' && home.selectedId
      ? (home.projects || []).find(function (item) { return item.projectId === home.selectedId; }) : null;
    if (!project) {
      slot.replaceChildren();
      slot.removeAttribute('data-project');
      return;
    }
    var previous = slot.querySelector('.lh-drawer');
    var same = previous && slot.getAttribute('data-project') === project.projectId;
    var top = same ? previous.scrollTop : 0;
    slot.setAttribute('data-project', project.projectId);
    var drawer = el('aside', {
      class: 'lh-drawer' + (previous ? '' : ' enter'), role: 'dialog', 'aria-label': project.displayName || shortPath(project.fullPath),
      tabindex: '-1',
    }, [renderDetail(project)]);
    slot.replaceChildren(el('div', { class: 'lh-backdrop', onclick: closeDrawer }), drawer);
    drawer.scrollTop = top;
    if (!previous) { drawer.focus({ preventScroll: true }); }
  }

  function renderDetail(project) {
    var id = project.projectId;
    var state = home.sessions[id] || { items: [], loading: true };
    var query = home.query;
    var items = state.items.filter(function (session) {
      return matches(query, [sessionTitle(session)]) || matches(query, [project.displayName, project.fullPath]);
    });
    var rename = renameField('project', id, project.displayName, function (name) { actions.renameProject(id, name); });

    var head = el('div', { class: 'lh-detail-head' }, [
      el('div', { class: 'lh-detail-title' }, [
        rename || el('h2', { class: 'lh-title' }, [
          project.isStarred ? icon('star', 'starred') : null,
          el('span', { text: project.displayName || shortPath(project.fullPath) }),
        ]),
        el('div', { class: 'lh-path', text: shortPath(project.fullPath) }),
      ]),
      btn('', { icon: 'close', cls: 'lh-drawer-close', title: '关闭（Esc）', onclick: closeDrawer }),
    ]);

    var current = groupOf(project) || '';
    var picker = el('select', {
      class: 'lh-group-select', 'aria-label': '分类',
      onchange: function () { assignPath(project.fullPath, picker.value || null); },
    }, [el('option', { value: '', text: '未分类' })].concat(groupList().map(function (group) {
      return el('option', { value: group.id, text: group.name });
    })));
    picker.value = current;

    var toolbar = el('div', { class: 'lh-toolbar' }, [
      continueButton(id, false),
      btn('新对话', { icon: 'plus', onclick: function () { newSession(id); } }),
      IS_LOCAL ? btn('Finder', { icon: 'reveal', title: '在 Finder 中打开项目文件夹', onclick: function () { openInFinder(id); } }) : null,
      btn(project.isStarred ? '取消收藏' : '收藏', { icon: 'star', onclick: function () { actions.toggleStar(project); } }),
      btn('重命名', { icon: 'pencil', onclick: function () { startRename('project', id, project.displayName || ''); } }),
      dangerBtn('归档', '确定归档?', { icon: 'archive', title: '归档项目（可在“已归档”里恢复）' }, function () { actions.archiveProject(id); }),
      groupsReady() ? el('label', { class: 'lh-group-pick' }, [el('span', { text: '分类' }), picker]) : null,
    ]);

    var rows = items.map(function (session) { return sessionRow(session, project); });
    var list;
    if (state.error) { list = empty(state.error); }
    else if (!rows.length) { list = empty(state.loading ? '加载中…' : query ? '没有匹配的会话' : '还没有会话，点“新对话”开始'); }
    else { list = el('div', { class: 'lh-rows' }, rows); }

    return el('section', { class: 'lh-detail', 'aria-label': project.displayName }, [
      head,
      toolbar,
      el('h3', { class: 'lh-h2' }, ['会话', el('span', { class: 'lh-count', text: String(state.total || items.length) })]),
      list,
      state.hasMore ? btn(state.loading ? '加载中…' : '加载更多', { cls: 'lh-more', onclick: function () { loadSessions(id, true); } }) : null,
    ]);
  }

  function sessionRow(session, project) {
    var id = String(session.id);
    var title = sessionTitle(session);
    var running = tabOf(id);
    var rename = renameField('session', id, title, function (name) { actions.renameSession(id, name); });
    var info = { title: title, projectId: project.projectId, projectName: project.displayName };
    var provider = session.__provider || session.provider;
    return el('div', {
      class: 'lh-row', role: 'button', tabindex: '0',
      onclick: function () { if (!rename) { openSession(id, info); } },
      onkeydown: function (event) { if (event.key === 'Enter' && !rename) { openSession(id, info); } },
    }, [
      running ? el('span', { class: 'lt-dot' + DOT_CLASS[dotState(running)], title: dotText(running) }) : el('span', { class: 'lt-dot none' }),
      el('div', { class: 'lh-row-main' }, [
        rename || el('div', { class: 'lh-row-title', text: title }),
        el('div', { class: 'lh-sub', text: [ago(session.lastActivity), running ? 'Shell 运行中' : '', provider && provider !== 'claude' ? provider : '']
          .filter(Boolean).join(' · ') }),
      ]),
      rename ? null : noHover() ? moreButton(title, function () {
        return [
          IS_LOCAL ? { icon: 'terminal', label: '在终端窗口打开', action: function () { openInTerminalWindow(id); } } : null,
          { icon: 'pencil', label: '重命名', action: function () { startRename('session', id, title); } },
          { icon: 'archive', label: '归档', sub: '以后可以在“已归档”里恢复', danger: '再点一次归档', action: function () { actions.archiveSession(id); } },
        ];
      }) : el('div', { class: 'lh-row-actions' }, [
        IS_LOCAL ? btn('', { icon: 'terminal', title: '在终端窗口打开', onclick: function () { openInTerminalWindow(id); } }) : null,
        btn('', { icon: 'pencil', title: '重命名', onclick: function () { startRename('session', id, title); } }),
        dangerBtn('', '归档?', { icon: 'archive', title: '归档会话（可在“已归档”里恢复）' }, function () { actions.archiveSession(id); }),
      ]),
    ]);
  }

  // ----- 最近项目：按最近一次打开标签（网页连上它的 Claude）的时间排 -----
  // 时间由 launcher 记（见 recent-projects.mjs），换浏览器、换设备打开的也算。

  function renderRecentView() {
    if (!home.projects || !home.opened) { return empty(home.failed ? '读取项目失败，点右上角的刷新重试' : '加载中…'); }
    if (home.opened.failed) { return empty('读取最近项目失败。launcher 重启后才有这个功能，或者点右上角的刷新再试。'); }
    var opened = home.opened.times;
    var running = {};
    allTabs().forEach(function (tab) {
      if (tab.projectId) { (running[tab.projectId] = running[tab.projectId] || []).push(tab); }
    });
    // 有记录的按时间排；还开着标签但没有记录的（理论上不会有）排在后面
    var list = (home.projects || []).filter(function (project) {
      return (opened[project.fullPath] || running[project.projectId])
        && matches(home.query, [project.displayName, project.fullPath, groupName(groupOf(project))]);
    }).sort(function (a, b) { return (opened[b.fullPath] || 0) - (opened[a.fullPath] || 0); });
    if (!list.length) { return empty(home.query ? '没有匹配的项目' : '还没有打开过标签的项目'); }
    return el('div', { class: 'lh-cards lh-recent' }, list.map(function (project) {
      return projectCard(project, running[project.projectId] || [], { opened: opened[project.fullPath] });
    }));
  }

  // ----- 已归档：恢复或永久删除 -----

  function renderArchivedView() {
    var archived = home.archived;
    if (!archived) { return empty('加载中…'); }
    if (archived.failed) { return empty('读取已归档内容失败，点右上角的刷新重试'); }
    var query = home.query;
    var projects = archived.projects.filter(function (project) { return matches(query, [project.displayName, project.fullPath]); });
    var sessions = archived.sessions.filter(function (session) { return matches(query, [session.sessionTitle, session.projectDisplayName]); });
    var forever = '永久删除会同时删掉对话记录文件，不能恢复';

    return el('div', { class: 'lh-archived' }, [
      el('h3', { class: 'lh-h2' }, ['已归档的项目', el('span', { class: 'lh-count', text: String(projects.length) })]),
      projects.length ? el('div', { class: 'lh-rows' }, projects.map(function (project) {
        return el('div', { class: 'lh-row static' }, [
          el('div', { class: 'lh-row-main' }, [
            el('div', { class: 'lh-row-title', text: project.displayName || shortPath(project.fullPath) }),
            el('div', { class: 'lh-sub', text: shortPath(project.fullPath) }),
          ]),
          el('div', { class: 'lh-row-actions visible' }, [
            btn('恢复', { cls: 'small', onclick: function () { actions.restoreProject(project.projectId); } }),
            dangerBtn('永久删除', '确定删除?', { cls: 'small', title: forever }, function () { actions.deleteProjectForever(project.projectId); }),
          ]),
        ]);
      })) : empty('没有已归档的项目'),
      el('h3', { class: 'lh-h2' }, ['已归档的会话', el('span', { class: 'lh-count', text: String(sessions.length) })]),
      sessions.length ? el('div', { class: 'lh-rows' }, sessions.map(function (session) {
        return el('div', { class: 'lh-row static' }, [
          el('div', { class: 'lh-row-main' }, [
            el('div', { class: 'lh-row-title', text: session.sessionTitle || session.sessionId }),
            el('div', { class: 'lh-sub', text: [session.projectDisplayName, ago(session.lastActivity),
              session.isProjectArchived ? '所在项目已归档' : ''].filter(Boolean).join(' · ') }),
          ]),
          el('div', { class: 'lh-row-actions visible' }, [
            btn('恢复', { cls: 'small', onclick: function () { actions.restoreSession(session.sessionId); } }),
            dangerBtn('永久删除', '确定删除?', { cls: 'small', title: forever }, function () { actions.deleteSessionForever(session.sessionId); }),
          ]),
        ]);
      })) : empty('没有已归档的会话'),
    ]);
  }

  // ================= 左侧边栏：会话 =================
  // 和文件目录共用一个面板，标题下面切换。列出当前项目正在运行的会话：
  //   - 分支（/fork）缩进在原会话下面；
  //   - 后台运行、还没打开的 Claude 也列出来，点了才接上；
  //   - 互发过消息的会话写在下面，点了切过去（可能在别的项目里）。
  // 后台会话和关系由 launcher 提供（session-links.mjs），老 launcher 没有时只列标签里的会话。

  // 看“会话”还是“文件”，每个标签（项目）各记各的，没选过的是“会话”。views 只存选了“文件”的：{ 项目 ID: 1 }。
  // local-side-view 是以前所有标签共用的那一份，留给打开页面后的第一个标签。
  var side = { view: 'sessions', views: pref('local-side-views', null), histories: {}, signature: '' };
  if (!side.views || typeof side.views !== 'object') { side.views = {}; side.inherited = pref('local-side-view', 'sessions') === 'files'; }

  function rememberView(projectId) {
    if (side.view === 'files') { side.views[projectId] = 1; } else { delete side.views[projectId]; }
    savePref('local-side-views', side.views);
  }

  // 换到了别的标签：放下原来的，换上它自己的
  function enterSide(before, projectId, panel) {
    if (side.inherited) { side.view = 'files'; rememberView(projectId); }
    side.inherited = false;
    side.view = side.views[projectId] ? 'files' : 'sessions';
    side.signature = '';
    if (before) { side.histories[before] = past.open; }
    past.open = Boolean(side.histories[projectId]);
    past.query = '';
    past.projectId = null; // 开着的话，syncFiles 最后会重画
    panel.classList.toggle('ls-history-open', past.open);
    panel.querySelector('.ls-history-search').value = '';
  }

  function setSideView(view) {
    syncFiles(); // 刚换标签、还没来得及换上它自己的，先换好再改
    side.view = view;
    if (files.projectId) { rememberView(files.projectId); }
    side.signature = '';
    syncFiles();
    if (view === 'files') { loadFiles(); }
  }

  // 打开侧边栏并切到某个视图。
  function showSide(view) {
    if (isMobile()) {
      files.drawerOpen = true;
    } else if (!files.dockedOpen) {
      files.dockedOpen = true;
      savePref('local-files-open', true);
    }
    setSideView(view);
    renderTabs();
  }

  function currentGroup() {
    var id = files.projectId;
    return (id && projectTabs().find(function (group) { return group.projectId === id; }))
      || { key: id, projectId: id, tabs: [], background: backgroundSessions().filter(function (item) { return item.projectId === id; }) };
  }

  // 排成一列：[{ tab, depth }]，分支跟在原会话后面。原会话不在这个项目里或已经结束的，按顶层排。
  function sessionOrder(group) {
    var all = group.tabs.concat(group.background);
    var rows = [];
    var placed = {};
    function place(tab, depth) {
      if (placed[tab.key]) { return; }
      placed[tab.key] = true;
      rows.push({ tab: tab, depth: depth });
      all.forEach(function (child) { if (child.parentKey === tab.key) { place(child, depth + 1); } });
    }
    all.forEach(function (tab) {
      if (!all.some(function (other) { return other !== tab && other.key === tab.parentKey; })) { place(tab, 0); }
    });
    all.forEach(function (tab) { place(tab, 0); }); // 万一关系成环，也不能漏掉
    return rows;
  }

  // 把这个项目里有新消息（蓝点）的会话都记为看过。等你选择（橙点）的不动：那不是看一眼就能了结的。
  function markAllRead(list) {
    var changed = false;
    list.forEach(function (tab) {
      if (dotState(tab) !== 'unread') { return; }
      seen[tabUid(tab)] = Math.max(tab.statusAt || 0, serverNow());
      changed = true;
    });
    if (!changed) { return; }
    savePref(SEEN_PREF, seen);
    tabs.signature = '';
    renderTabs();
    renderSessions();
    renderHomeParts();
  }

  function renderSessions() {
    var panel = document.getElementById('local-files');
    if (!panel || !tabs.loggedIn) { return; }
    var group = currentGroup();
    var activeKey = activeTabKey();
    var rows = sessionOrder(group);
    var all = rows.map(function (row) { return row.tab; });
    // 看着文件、或者侧边栏收起时，别的会话有新消息或在等你选择也要看得到
    var state = projectRunState(all.filter(function (tab) { return tab.key !== activeKey; }));
    var unread = all.filter(function (tab) { return dotState(tab) === 'unread'; });
    var signature = JSON.stringify([files.projectId, activeKey, state, noHover(), rows.map(function (row) {
      var tab = row.tab;
      return [tab.key, row.depth, tab.sessionId, tabLabel(tab), dotState(tab), dotText(tab), tab.agentName];
    })]);
    var list = panel.querySelector('.ls-list');
    if (signature === side.signature && side.rendered === list) { return; }
    side.signature = signature;
    side.rendered = list;
    panel.querySelector('.ls-total').textContent = all.length ? String(all.length) : '';
    document.querySelectorAll('#local-files .ls-alert, #local-files-rail .ls-alert').forEach(function (dot) {
      dot.hidden = state !== 'unread' && state !== 'waiting';
      dot.className = 'lt-dot ls-alert' + DOT_CLASS[state];
      dot.title = state === 'waiting' ? '有会话在等你选择' : '别的会话有新消息';
    });
    var bar = panel.querySelector('.ls-bar');
    bar.hidden = !unread.length;
    bar.querySelector('.ls-bar-text').textContent = unread.length + ' 个会话有新消息';
    bar.querySelector('.ls-read-all').onclick = function () { markAllRead(currentGroup().tabs.concat(currentGroup().background)); };
    var scroll = list.scrollTop;
    list.replaceChildren.apply(list, all.length
      ? rows.map(function (row) { return sessionItem(row.tab, row.depth, row.tab.key === activeKey); })
      : [el('p', { class: 'lf-empty', text: '这个项目没有正在运行的会话' })]);
    list.scrollTop = scroll;
  }

  // ---------- 历史对话：在侧边栏里接着以前的对话，不用回主页 ----------
  // 列表原地换成这个项目的全部对话（和主页项目详情里的是同一份），开着的排在原位置、带状态点，点了切过去。
  var past = { open: false, query: '', projectId: null };

  function setHistory(open) {
    past.open = open;
    past.query = '';
    var panel = ensureFilesPanel();
    panel.classList.toggle('ls-history-open', open);
    panel.querySelector('.ls-history-search').value = '';
    if (!open) { return; }
    past.projectId = files.projectId;
    panel.querySelector('.ls-history-list').scrollTop = 0;
    if (files.projectId) { loadSessions(files.projectId, false); }
    renderHistory();
    if (!isMobile()) { panel.querySelector('.ls-history-search').focus(); }
  }

  function openHistory() {
    if (home.open || !currentProject()) { toast('先打开一个项目'); return; }
    showSide('sessions');
    setHistory(true);
  }

  function renderHistory() {
    var panel = document.getElementById('local-files');
    if (!past.open || !panel) { return; }
    var projectId = files.projectId;
    if (projectId && past.projectId !== projectId) { past.projectId = projectId; loadSessions(projectId, false); }
    var state = home.sessions[projectId] || { items: [], loading: true };
    var query = past.query.trim().toLowerCase();
    var items = state.items.filter(function (session) { return !query || sessionTitle(session).toLowerCase().indexOf(query) >= 0; });
    // 在搜、但还有没读进来的：接着往下读，直到够一屏
    if (query && state.hasMore && !state.loading && !state.error && items.length < 30) { loadSessions(projectId, true); state = home.sessions[projectId]; }
    var project = files.project || {};
    var active = activeTabKey();
    var rows = items.map(function (session) {
      var id = String(session.id);
      var tab = tabOf(id);
      var title = sessionTitle(session);
      return el('div', {
        class: 'ls-item' + (tab && tab.key === active ? ' active' : ''), role: 'button', tabindex: '0', title: title,
        draggable: 'true', ondragstart: function (event) { startSessionDrag(event, tab ? sessionRef(tab) : { id: id, key: null, name: '', title: title, live: false }); },
        onclick: function () { resume(); },
        onkeydown: function (event) { if (event.key === 'Enter') { resume(); } },
      }, [
        el('div', { class: 'ls-top' }, [tab ? tabDot(tab) : el('span', { class: 'lt-dot none' }), el('span', { class: 'ls-title', text: title })]),
        el('div', { class: 'ls-sub', text: [ago(session.lastActivity), tab ? '开着' : ''].filter(Boolean).join(' · ') }),
      ]);
      function resume() {
        setHistory(false);
        if (tab && tab.key === active) { closeFilesDrawer(); } else if (tab) { activateTab(tab); } else { openSession(id, { title: title, projectId: projectId, projectName: project.displayName }); }
      }
    });
    var note = state.error ? state.error : rows.length ? '' : state.loading ? '加载中…' : query ? '没有匹配的对话' : '这个项目还没有对话';
    var list = panel.querySelector('.ls-history-list');
    var scroll = list.scrollTop;
    list.replaceChildren.apply(list, rows.concat([
      note ? el('p', { class: 'lf-empty', text: note }) : null,
      state.hasMore && rows.length ? btn(state.loading ? '加载中…' : '更早的对话', { cls: 'ls-history-more', onclick: function () { loadSessions(projectId, true); renderHistory(); } }) : null,
    ].filter(Boolean)));
    list.scrollTop = scroll;
  }

  // ---------- 引用会话 ----------
  // 把会话拖到输入框（阅读视图或终端）：Claude 看到这段话就知道去找哪个会话。正在运行的可以用 SendMessage 直接对话。
  var SESSION_TYPE = 'application/x-cloudcli-session';

  function sessionRef(tab) {
    return { id: tab.claudeSessionId || tab.sessionId, key: tab.key, name: tab.agentName || '', title: tabLabel(tab), live: Boolean(tab.agentName) };
  }

  function sessionRefText(ref) {
    var title = String(ref.title || '').replace(/[「」［］\n]/g, ' ').trim().slice(0, 80);
    return '［引用会话「' + title + '」：' + (ref.live && ref.name
      ? '正在运行，可以用 SendMessage 发给 "' + String(ref.name).replace(/\n/g, ' ') + '" 和它对话；' : '没在运行，只能看它的对话记录；') + '会话 ID ' + ref.id + '］';
  }

  function startSessionDrag(event, ref) {
    if (!ref.id) { event.preventDefault(); toast('这个会话还没有内容，不能引用'); return; }
    event.dataTransfer.setData(SESSION_TYPE, JSON.stringify(ref));
    event.dataTransfer.setData('text/plain', sessionRefText(ref)); // 拖进终端：输入这段话
    event.dataTransfer.effectAllowed = 'copy';
  }

  // 手机上不能拖：从列表里挑一个
  function pickSession(done) {
    openSheet({
      title: '引用一个会话',
      render: function (close) {
        var own = pageTabKey();
        var rows = [];
        projectTabs().forEach(function (group) {
          var list = group.tabs.concat(group.background || []).filter(function (tab) { return tab.key !== own && (tab.claudeSessionId || tab.sessionId); });
          if (!list.length) { return; }
          rows.push(el('div', { class: 'l-sw-group' }, [el('span', { class: 'l-sw-group-name', text: group.name || (group.path ? shortPath(group.path) : '会话') })]));
          list.forEach(function (tab) {
            rows.push(el('button', { type: 'button', class: 'l-sw-row', onclick: function () { close(); done(sessionRef(tab)); } }, [
              el('span', { class: 'lt-dot' + DOT_CLASS[dotState(tab)] }),
              el('span', { class: 'l-sw-main' }, [el('span', { class: 'l-sw-title', text: tabLabel(tab) }), el('span', { class: 'l-sw-sub', text: dotText(tab) })]),
            ]));
          });
        });
        return rows.length ? rows : [el('div', { class: 'l-sw-empty', text: '没有别的会话在运行' })];
      },
    });
  }

  // 按会话 ID 打开：开着的切过去，没开的恢复。info 里没有项目时问一下服务器
  function goToSession(id, info) {
    var tab = allTabs().find(function (item) { return item.sessionId === id || item.claudeSessionId === id; });
    if (tab) {
      if (home.open || tab.key !== pageTabKey()) { activateTab(tab); }
      return Promise.resolve({ key: tab.key, sessionId: tab.sessionId });
    }
    return api('/__local/search/session?id=' + enc(id)).then(function (result) {
      if (!result.ok) { toast(errorText(result, '打不开这个会话')); return null; }
      openSession(result.body.sessionId, { title: result.body.title || (info && info.title), projectId: result.body.projectId, projectName: result.body.projectName });
      return { key: null, sessionId: result.body.sessionId };
    });
  }

  // ---------- Claude 要在网页上做的事（show_in_ui、suggest_command，见 ui-tools.mjs） ----------
  // 只有正看着那个会话的网页去做；先领取，别的设备就不会再做一遍。
  var takenRequests = {};
  function handleRequests(list) {
    if (document.hidden || home.open) { return; }
    var key = pageTabKey();
    (Array.isArray(list) ? list : []).forEach(function (request) {
      if (!request || request.key !== key || !request.action || takenRequests[request.id]) { return; }
      takenRequests[request.id] = true;
      send('POST', '/__local/ui-requests/take', { id: request.id }).then(function (result) {
        if (result.ok && pageTabKey() === key) { runRequest(request.action); }
      });
    });
  }

  function runRequest(action) {
    if (action.view === 'file') { if (openFileInEditor(action.path)) { toast('Claude 打开了 ' + action.path.split('/').pop()); } }
    if (action.view === 'files') { showSide('files'); }
    if (action.view === 'tasks' && L.side) { L.side.open('tasks', null); }
    if (action.view === 'terminal' && L.side) { L.side.open('terminal'); }
    if (action.view === 'usage' && L.usage) { L.usage.open(); }
    if (action.view === 'search' && L.openSearch) { L.openSearch(action.query); }
    if (action.view === 'command' && L.side) { L.side.suggest(action.command); toast('Claude 在终端里填好了一条命令，看过再按回车'); }
  }

  function sessionItem(tab, depth, active) {
    var label = tabLabel(tab);
    var ended = tab.pending || tab.background;
    var ref = sessionRef(tab);
    var close = noHover() ? (ended && (active || !ref.id) ? null : moreButton(label, function () {
      return [
        !active && ref.id && L.reader ? { icon: 'chat', label: '引用到输入框', sub: '让 Claude 去看它的记录，或者和它对话', action: function () {
          closeFilesDrawer();
          if (L.reader.shown()) { L.reader.addRef(ref); } else { toast('先切到阅读视图，再引用'); }
        } } : null,
        ended ? null : { icon: 'close', label: '结束这个会话', sub: '对话记录还在，以后能恢复', danger: '再点一次结束', action: function () { closeTab(tab); } },
      ];
    })) : ended ? null : el('button', {
      type: 'button', class: 'lt-close', title: '结束这个会话', 'aria-label': '结束 ' + label,
      onclick: function (event) { event.stopPropagation(); confirmFirst(close, '结束?', function () { closeTab(tab); }); },
    }, [icon('close')]);
    return el('div', {
      class: 'ls-item' + (active ? ' active' : ''), role: 'button', tabindex: '0', 'aria-current': active ? 'true' : null,
      'data-key': tab.key, style: 'margin-left:' + Math.min(depth, 4) * 14 + 'px',
      title: label + (tab.agentName ? '\n让 Claude 给它发消息时用的名字：' + tab.agentName : '') + (active ? '' : '\n拖到输入框可以引用它'),
      draggable: 'true', ondragstart: function (event) { startSessionDrag(event, sessionRef(tab)); },
      onclick: function () { if (active) { closeFilesDrawer(); } else { activateTab(tab); } },
      onkeydown: function (event) { if (event.key === 'Enter' && event.target === event.currentTarget) { activateTab(tab); } },
    }, [
      el('div', { class: 'ls-top' }, [
        tabDot(tab),
        depth ? icon('branch', 'ls-branch') : null,
        el('span', { class: 'ls-title', text: label }),
        close,
      ]),
      el('div', { class: 'ls-sub', text: [tab.background ? '后台' : '', dotText(tab), tab.agentName !== label ? tab.agentName : ''].filter(Boolean).join(' · ') }),
    ]);
  }

  // ================= 左侧边栏：文件目录 =================
  // 原来的侧栏（项目列表）被藏起来，换成当前项目的文件目录。桌面上停靠在左边，
  // 可以拖动右边缘调宽度；手机上从左边滑出，顶部的面板按钮或原来的菜单按钮都能打开。

  var files = {
    projectId: null, project: null, legacy: false,
    expanded: {}, query: '', search: null, selected: null,
    dockedOpen: pref('local-files-open', true), drawerOpen: false, width: pref('local-files-width', 280),
  };
  var MAX_ROWS = 3000;

  function filesVisible() {
    return side.view === 'files' && Boolean(document.getElementById('local-files'))
      && document.documentElement.classList.contains('local-files-shown');
  }

  function toggleFiles() {
    if (isMobile()) {
      files.drawerOpen = !files.drawerOpen;
    } else {
      files.dockedOpen = !files.dockedOpen;
      savePref('local-files-open', files.dockedOpen);
    }
    tabs.signature = '';
    syncFiles();
    renderTabs();
  }

  function closeFilesDrawer() {
    if (files.drawerOpen) {
      files.drawerOpen = false;
      syncFiles();
    }
  }

  // 切标签时主程序要过一会儿才换到新项目，目录不等它：先按要去的项目显示，主程序跟上（或 8 秒后）就不再需要。
  function hintFilesProject(projectId) {
    var project = appProject(projectId)
      || (home.projects || []).find(function (item) { return item.projectId === projectId; });
    files.hint = project ? { project: project, at: Date.now() } : null;
  }

  function filesProject() {
    if (!tabs.loggedIn || home.open) { return null; }
    var current = currentProject();
    var hint = files.hint;
    if (hint && Date.now() - hint.at < 8000 && !(current && current.projectId === hint.project.projectId)) {
      return hint.project;
    }
    files.hint = null;
    return current;
  }

  // 文件目录按文件夹懒加载：点开一个文件夹才读那一层（launcher 的 /__local/files-dir），没有总数限制。
  // 每个项目读过的文件夹留着，切回来马上显示，后台再读新的：
  //   dirsByProject[项目 ID][文件夹路径（根目录是 ''）] = { entries, truncated, error, loading, raw }
  // 刷新时只重新读根目录和展开着的文件夹，收起的扔掉，下次点开再读。
  var ROOT_DIR = '';
  var dirsByProject = {};
  var prefetching = false;

  function projectDirs(projectId) {
    return dirsByProject[projectId] || (dirsByProject[projectId] = {});
  }

  function currentDirs() {
    return files.projectId ? projectDirs(files.projectId) : {};
  }

  // 标签里的项目还没读过根目录的，趁空闲一个一个先读好（只读一层，很快）。
  function prefetchTrees() {
    if (prefetching || document.hidden) { return; }
    var projectId = allTabs().map(function (tab) { return tab.projectId; }).find(function (id) {
      return id && !dirsByProject[id] && id !== files.projectId;
    });
    if (!projectId) { return; }
    prefetching = true;
    loadDir(projectId, ROOT_DIR).then(function () {
      prefetching = false;
      prefetchTrees();
    });
  }

  function syncFiles() {
    var root = document.documentElement;
    var project = filesProject();
    var docked = Boolean(project) && !isMobile() && files.dockedOpen;
    var shown = docked || (Boolean(project) && isMobile() && files.drawerOpen);
    // 桌面上收起后留一条窄边，展开按钮和展开时标题里的按钮在同一个位置，来回点不用找。
    var rail = Boolean(project) && !isMobile() && !files.dockedOpen;
    root.classList.toggle('local-files-docked', docked);
    root.classList.toggle('local-files-shown', shown);
    root.classList.toggle('local-files-rail', rail);
    if (!project) { return; }
    var panel = ensureFilesPanel();
    var changed = files.projectId !== project.projectId;
    if (changed) { enterSide(files.projectId, project.projectId, panel); }
    ['sessions', 'files'].forEach(function (view) {
      var on = side.view === view;
      panel.classList.toggle('view-' + view, on);
      var button = panel.querySelector('.ls-switch [data-view="' + view + '"]');
      button.classList.toggle('active', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (changed) {
      files.projectId = project.projectId;
      files.query = '';
      files.search = null;
      clearTimeout(files.searchTimer);
      panel.querySelector('.lf-search').value = '';
      resetRemotes();
      renderFileTree(); // 读过的先显示（没读过显示“加载中…”）
      loadFiles();
    } else if (files.rendered !== panel.querySelector('.lf-tree')) {
      renderFileTree(); // 面板被重新建过（比如短暂掉线后又登录上），把已有的目录画回去
    }
    if (files.project !== project) {
      files.project = project;
      panel.querySelector('.lf-name').textContent = project.displayName || shortPath(project.fullPath);
      panel.querySelector('.lf-name').title = project.fullPath || '';
    }
    renderSessions();
    if (past.open && past.projectId !== files.projectId) { renderHistory(); }
  }

  var SEARCH_KEY = /Mac|iP(hone|ad)/.test(navigator.platform) ? '⌘K' : 'Ctrl+K';
  function ensureFilesPanel() {
    var panel = document.getElementById('local-files');
    if (panel) { return panel; }
    document.documentElement.style.setProperty('--local-files-w', files.width + 'px');
    var search = el('input', {
      type: 'search', class: 'lf-search', placeholder: '筛选文件', 'aria-label': '筛选文件',
      oninput: function () { files.query = search.value.trim().toLowerCase(); startSearch(); },
    });
    var handle = el('div', { class: 'lf-resize', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': '调整侧边栏宽度' });
    function viewButton(view, label, extra) {
      return el('button', { type: 'button', 'data-view': view, onclick: function () { setSideView(view); } },
        [el('span', { text: label })].concat(extra || []));
    }
    panel = el('aside', { id: 'local-files', 'aria-label': '侧边栏' }, [
      el('div', { class: 'lf-head' }, [
        btn('', { icon: 'panel', cls: 'lf-toggle', title: '收起侧边栏', onclick: function () { toggleFiles(); } }),
        el('button', { type: 'button', class: 'lf-home', onclick: function () { closeFilesDrawer(); openHome(); } }, [icon('home'), el('span', { text: '主页' })]), // 只在手机上有
        el('div', { class: 'lf-name' }),
        IS_LOCAL ? btn('', { icon: 'reveal', title: '在 Finder 中打开项目文件夹', onclick: function () { openInFinder(files.projectId); } }) : null,
        btn('', { icon: 'server', cls: 'lf-add-remote', title: '添加远程 SSH 目录', onclick: function () { openRemoteForm(); } }),
        btn('', { icon: 'refresh', cls: 'lf-refresh', title: '刷新', onclick: function () { loadFiles(true); refreshRemoteDirs(); } }),
      ]),
      el('div', { class: 'ls-switch', role: 'group', 'aria-label': '侧边栏显示' }, [
        viewButton('sessions', '会话', [el('span', { class: 'ls-total' }), el('span', { class: 'lt-dot ls-alert', hidden: true })]),
        viewButton('files', '文件'),
      ]),
      el('div', { class: 'ls-bar', hidden: true }, [
        el('span', { class: 'ls-bar-text' }),
        el('button', { type: 'button', class: 'ls-read-all', title: '把有新消息（蓝点）的会话都记为看过；等你选择（橙点）的不变' }, ['全部已读']),
      ]),
      el('div', { class: 'ls-list' }),
      el('div', { class: 'ls-history' }, [
        el('div', { class: 'ls-history-head' }, [
          btn('', { icon: 'chevron', cls: 'ls-history-back', title: '返回正在运行的会话', onclick: function () { setHistory(false); } }),
          el('input', {
            type: 'search', class: 'lf-search ls-history-search', placeholder: '搜索以前的对话', 'aria-label': '搜索以前的对话',
            oninput: function (event) { past.query = event.target.value; renderHistory(); },
            onkeydown: function (event) {
              if (event.key === 'Escape') { event.stopPropagation(); setHistory(false); }
              if (event.key === 'Enter' && !event.isComposing && past.query.trim()) { var first = document.querySelector('#local-files .ls-history-list .ls-item'); if (first) { first.click(); } }
            },
          }),
        ]),
        el('div', { class: 'ls-history-list' }),
      ]),
      el('div', { class: 'ls-foot' }, [
        btn('', { icon: 'search', cls: 'ls-search', title: '搜索所有对话和记忆（' + SEARCH_KEY + '）', onclick: function () { if (L.openSearch) { closeFilesDrawer(); L.openSearch(); } } }),
        btn('新对话', { icon: 'plus', cls: 'ls-new', title: '在这个项目里开一个新对话', onclick: function () { if (files.projectId) { setHistory(false); newSession(files.projectId); } } }),
        btn('历史', { icon: 'history', cls: 'ls-old', title: '接着这个项目以前的对话', onclick: function () { setHistory(!past.open); } }),
      ]),
      el('div', { class: 'lf-search-wrap' }, [search]),
      el('div', { class: 'lf-remote-form', hidden: true }),
      el('div', { class: 'lf-tree', role: 'tree' }),
      handle,
    ]);
    document.body.appendChild(panel);
    document.body.appendChild(el('div', { id: 'local-files-backdrop', onclick: closeFilesDrawer }));
    document.body.appendChild(el('div', { id: 'local-files-rail' }, [
      btn('', { icon: 'panel', cls: 'lf-toggle', title: '展开侧边栏', onclick: function () { toggleFiles(); } }),
      btn('', { icon: 'chat', cls: 'ls-rail', title: '会话', onclick: function () { showSide('sessions'); } }),
      btn('', { icon: 'folder', title: '文件', onclick: function () { showSide('files'); } }),
      btn('', { icon: 'search', title: '搜索所有对话和记忆（' + SEARCH_KEY + '）', onclick: function () { if (L.openSearch) { L.openSearch(); } } }),
      el('span', { class: 'lt-dot ls-alert', hidden: true }),
    ]));
    installResize(handle);
    return panel;
  }

  function installResize(handle) {
    var start = null;
    handle.addEventListener('pointerdown', function (event) {
      start = { x: event.clientX, width: files.width };
      handle.setPointerCapture(event.pointerId);
      document.body.style.userSelect = 'none';
    });
    handle.addEventListener('pointermove', function (event) {
      if (!start) { return; }
      files.width = Math.max(180, Math.min(600, start.width + event.clientX - start.x));
      document.documentElement.style.setProperty('--local-files-w', files.width + 'px');
    });
    function end() {
      if (!start) { return; }
      start = null;
      document.body.style.userSelect = '';
      savePref('local-files-width', files.width);
    }
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    handle.addEventListener('dblclick', function () {
      files.width = 280;
      document.documentElement.style.setProperty('--local-files-w', '280px');
      savePref('local-files-width', 280);
    });
  }

  // 读文件目录：重新读根目录和展开着的文件夹（没变化不重画）。manual：点了刷新按钮——正在读的也重新读，
  // 读完一定重画，按钮转圈表示正在读；筛选着的话也重新找一遍。
  // 每次读取最多等 20 秒：以前请求卡住时一直不清，之后自动刷新和刷新按钮都不再起作用。
  var FILES_TIMEOUT_MS = 20000;

  function loadFiles(manual) {
    manual = manual === true;
    var projectId = files.projectId;
    if (!projectId) { return; }
    files.lastLoadAt = Date.now();
    var spin = {};
    if (manual) {
      files.spin = spin;
      setFilesSpinning(true);
      if (files.query) { runSearch(projectId, files.query); }
    }
    var done;
    if (files.legacy) {
      done = loadLegacy(projectId, manual);
    } else {
      var dirs = projectDirs(projectId);
      var wanted = openDirs(dirs);
      Object.keys(dirs).forEach(function (dirPath) { if (wanted.indexOf(dirPath) === -1) { delete dirs[dirPath]; } });
      done = Promise.all(wanted.map(function (dirPath) { return loadDir(projectId, dirPath, manual); }));
    }
    done.then(function () {
      if (files.spin === spin) { files.spin = null; setFilesSpinning(false); }
    });
  }

  // 根目录和展开着的文件夹（上级也都展开着、已经读过的才算）。
  function openDirs(dirs) {
    var result = [ROOT_DIR];
    (function walk(dirPath) {
      var state = dirs[dirPath];
      ((state && state.entries) || []).forEach(function (item) {
        if (item.type === 'directory' && files.expanded[item.path]) {
          result.push(item.path);
          walk(item.path);
        }
      });
    })(ROOT_DIR);
    return result;
  }

  function cleanEntry(item) {
    var entry = { name: String(item.name), path: String(item.path), type: item.type === 'directory' ? 'directory' : 'file' };
    if (item.hidden) { entry.hidden = true; }
    if (item.size > 0) { entry.size = Number(item.size); } // 只用来判断是不是大文件
    return entry;
  }

  // 读一个文件夹的一层，dirPath 为 '' 是项目根目录。返回的 Promise 不会失败。
  function loadDir(projectId, dirPath, manual) {
    var dirs = projectDirs(projectId);
    var state = dirs[dirPath] || (dirs[dirPath] = {});
    if (state.loading && !manual && Date.now() - state.loadingAt < FILES_TIMEOUT_MS + 1000) { return state.loading.done; }
    var token = {};
    state.loading = token;
    state.loadingAt = Date.now();
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, FILES_TIMEOUT_MS) : null;
    var url = '/__local/files-dir?projectId=' + enc(projectId) + (dirPath ? '&path=' + enc(dirPath) : '');
    token.done = api(url, controller ? { signal: controller.signal } : {}).then(function (result) {
      clearTimeout(timer);
      if (dirs[dirPath] !== state || state.loading !== token) { return; } // 这个文件夹收起后被扔掉了，或者后面又读了一次
      state.loading = false;
      var body = result.body;
      if (result.ok && !(body && Array.isArray(body.entries))) {
        // launcher 还没重启，没有这个接口（请求落到主程序，返回的不是 JSON）：照旧一次读完整个目录
        if (dirPath === ROOT_DIR) {
          files.legacy = true;
          return loadLegacy(projectId, manual);
        }
        body = null;
        result = { ok: false, status: 404, body: { error: '重启 launcher 后才能打开这个文件夹' } };
      }
      if (!result.ok) {
        // 自动刷新失败时已经显示的先留着；点刷新或者还什么都没有时才显示错误
        if (manual || !state.entries) {
          state.error = result.status === 0 ? '读取超时或连不上服务器，点刷新重试' : errorText(result, '读取文件夹失败');
          state.entries = null;
          state.raw = '';
          if (manual && dirPath === ROOT_DIR && files.projectId === projectId) { toast(state.error); }
          if (files.projectId === projectId) { renderFileTree(); }
        }
        return;
      }
      var raw = JSON.stringify(body);
      if (raw === state.raw && !state.error && !manual) { return; }
      state.raw = raw;
      state.error = null;
      state.entries = body.entries.filter(function (item) { return item && typeof item.name === 'string' && typeof item.path === 'string'; }).map(cleanEntry);
      state.truncated = Boolean(body.truncated);
      if (files.projectId === projectId) { renderFileTree(); }
    });
    return token.done;
  }

  // launcher 还没重启时的老办法：CloudCLI 的接口一次读完整个目录（太大会报错），拆成每个文件夹一层放进 dirs。
  function loadLegacy(projectId, manual) {
    return api('/api/file-tree/projects/' + enc(projectId) + '/files?respectGitignore=true').then(function (result) {
      var dirs = projectDirs(projectId);
      var root = dirs[ROOT_DIR] || (dirs[ROOT_DIR] = {});
      if (!result.ok) {
        if (manual || !root.entries) {
          root.error = result.status === 0 ? '读取超时或连不上服务器，点刷新重试' : errorText(result, '读取文件目录失败');
          root.entries = null;
          root.raw = '';
          if (manual && files.projectId === projectId) { toast(root.error); }
          if (files.projectId === projectId) { renderFileTree(); }
        }
        return;
      }
      var tree = unwrap(result.body);
      tree = Array.isArray(tree) ? tree : [];
      var raw = JSON.stringify(tree);
      if (raw === root.raw && !manual) { return; }
      Object.keys(dirs).forEach(function (dirPath) { delete dirs[dirPath]; });
      (function fill(dirPath, items) {
        dirs[dirPath] = { entries: items.map(cleanEntry), raw: dirPath === ROOT_DIR ? raw : '' };
        items.forEach(function (item) {
          if (item.type === 'directory' && Array.isArray(item.children)) { fill(item.path, item.children); }
        });
      })(ROOT_DIR, tree);
      if (files.projectId === projectId) { renderFileTree(); }
    });
  }

  // ---------- 筛选 ----------
  // 目录是懒加载的，没点开的文件夹网页里没有，所以在服务器上找（/__local/files-search），
  // 结果拼成只含匹配项和它们上级文件夹的树，全部展开。输入停下 250 毫秒再找。
  function startSearch() {
    clearTimeout(files.searchTimer);
    var query = files.query;
    var projectId = files.projectId;
    if (!query || !projectId) {
      files.search = null;
      renderFileTree();
      return;
    }
    // 上一次的结果先留着，找完再换
    files.search = Object.assign({}, files.search, { query: query, loading: true });
    renderFileTree();
    files.searchTimer = setTimeout(function () { runSearch(projectId, query); }, 250);
  }

  function runSearch(projectId, query) {
    var token = {};
    files.searchToken = token;
    function accept(search) {
      if (files.searchToken !== token || files.projectId !== projectId || files.query !== query) { return; }
      files.search = Object.assign({ query: query }, search);
      renderFileTree();
    }
    if (files.legacy) { accept(localSearch(query)); return; }
    api('/__local/files-search?projectId=' + enc(projectId) + '&q=' + enc(query)).then(function (result) {
      var body = result.body;
      if (result.ok && body && Array.isArray(body.matches)) {
        accept({ matches: body.matches.filter(function (item) { return item && typeof item.path === 'string'; }).map(cleanEntry), truncated: Boolean(body.truncated), root: body.root });
      } else if (result.ok) {
        accept(localSearch(query)); // launcher 还没重启：在已经读到的文件夹里找
      } else {
        accept({ error: result.status === 0 ? '搜索超时或连不上服务器' : errorText(result, '搜索失败') });
      }
    });
  }

  function localSearch(query) {
    var dirs = currentDirs();
    var matches = [];
    Object.keys(dirs).forEach(function (dirPath) {
      ((dirs[dirPath] && dirs[dirPath].entries) || []).forEach(function (item) {
        if (item.name.toLowerCase().indexOf(query) !== -1) { matches.push(item); }
      });
    });
    return { matches: matches, partial: !files.legacy };
  }

  // 匹配项拼成树：上级文件夹补上并展开（forceOpen），匹配到的文件夹本身不展开。
  function matchTree(matches, rootPath) {
    var top = [];
    var nodes = {};
    rootPath = String(rootPath || '').replace(/\/+$/, '');
    matches.forEach(function (match) {
      if (match.path.indexOf(rootPath + '/') !== 0) { return; }
      var parts = match.path.slice(rootPath.length + 1).split('/');
      var list = top;
      var current = rootPath;
      parts.forEach(function (part, index) {
        current += '/' + part;
        var last = index === parts.length - 1;
        var node = nodes[current];
        if (!node) {
          node = nodes[current] = last
            ? Object.assign({ children: [] }, match)
            : { name: part, path: current, type: 'directory', children: [] };
          list.push(node);
        }
        if (!last) { node.forceOpen = true; }
        list = node.children;
      });
    });
    return top;
  }

  function treeContainer() {
    var panel = document.getElementById('local-files');
    return panel ? panel.querySelector('.lf-tree') : null;
  }

  function setFilesSpinning(on) {
    var button = document.querySelector('#local-files .lf-refresh');
    if (button) { button.classList.toggle('spinning', Boolean(on)); }
  }

  // ================= 远程（SSH）目录 =================
  // 每个项目可以配几个远程服务器上的目录（存在本机 ~/.hub-ui/remotes.json），显示在本地文件下面。
  // 文件夹点开时才通过 ssh 读那一层；文件用 CloudCLI 自带的编辑器打开，预览、修改、保存和本地文件一样，
  // 路径是 /__ssh__/<ID>/...，launcher 认出来改走 ssh（见 remote-files.mjs）。
  var remote = { projectId: null, list: [], hosts: [], dirs: {}, expanded: {}, collapsed: {}, unsupported: false, form: null };

  function resetRemotes() {
    remote = { projectId: null, list: [], hosts: [], dirs: {}, expanded: {}, collapsed: {}, unsupported: remote.unsupported, form: null };
    renderRemoteForm();
    loadRemotes();
  }

  function loadRemotes() {
    var projectId = files.projectId;
    if (!projectId) { return; }
    api('/__local/remotes?projectId=' + enc(projectId)).then(function (result) {
      if (files.projectId !== projectId) { return; }
      remote.projectId = projectId;
      // launcher 还没重启时没有这个接口（请求会落到主程序，返回的不是 JSON）：不显示远程功能
      remote.unsupported = !result.body || (!result.ok && result.status === 404 && !result.body.error);
      remote.list = result.ok && Array.isArray(result.body.remotes) ? result.body.remotes : [];
      remote.hosts = result.ok && Array.isArray(result.body.hosts) ? result.body.hosts : [];
      remote.list.forEach(function (item) { if (folded['remote:' + item.id]) { remote.collapsed[item.id] = true; } });
      var button = document.querySelector('#local-files .lf-add-remote');
      if (button) { button.hidden = remote.unsupported; }
      renderFileTree();
    });
  }

  function remoteOf(marker) {
    return remote.list.find(function (item) { return marker === item.root || marker.indexOf(item.root + '/') === 0; }) || null;
  }

  // /__ssh__/<ID>/a/b → host:/a/b，给鼠标提示用
  function remoteTitle(marker) {
    var item = remoteOf(marker);
    return item ? item.host + ':' + item.path + marker.slice(item.root.length) : marker;
  }

  function loadRemoteDir(marker) {
    var projectId = files.projectId;
    var state = remote.dirs[marker] || (remote.dirs[marker] = {});
    if (state.loading) { return; }
    state.loading = true;
    api('/__local/remote-dir?projectId=' + enc(projectId) + '&path=' + enc(marker)).then(function (result) {
      state.loading = false;
      if (files.projectId !== projectId || remote.dirs[marker] !== state) { return; }
      if (!result.ok || !result.body || !Array.isArray(result.body.entries)) {
        state.error = errorText(result, '读取远程文件夹失败');
        state.entries = null;
      } else {
        var raw = JSON.stringify(result.body.entries);
        if (raw === state.raw && !state.error) { return; }
        state.raw = raw;
        state.entries = result.body.entries.map(function (entry) { return Object.assign({ remote: true }, entry); });
        state.truncated = Boolean(result.body.truncated);
        state.error = null;
      }
      renderFileTree();
    });
  }

  // 重新读看得见的远程文件夹（展开着的）；收起的扔掉，下次点开再读。
  function refreshRemoteDirs() {
    if (remote.projectId !== files.projectId) { return; }
    var visible = {};
    remote.list.forEach(function (item) { if (!remote.collapsed[item.id]) { visible[item.root] = true; } });
    Object.keys(remote.expanded).forEach(function (marker) {
      var owner = remoteOf(marker);
      if (remote.expanded[marker] && owner && visible[owner.root]) { visible[marker] = true; }
    });
    Object.keys(remote.dirs).forEach(function (marker) { if (!visible[marker]) { delete remote.dirs[marker]; } });
    Object.keys(visible).forEach(function (marker) {
      var state = remote.dirs[marker];
      if (state) { state.error = null; } // 出错的也重试
      loadRemoteDir(marker);
    });
  }

  function indentRow(text, depth) {
    return el('p', { class: 'lf-empty', style: 'padding-left:' + (20 + depth * 14) + 'px', text: text });
  }

  function remoteRows(rows) {
    if (files.query) { rows.push(el('p', { class: 'lf-empty lf-remote-section', text: '筛选只作用于本地文件，远程的没有找' })); return; }
    remote.list.forEach(function (item, index) {
      var open = !remote.collapsed[item.id];
      rows.push(remoteHead(item, open));
      if (!index) { rows[rows.length - 1].classList.add('lf-remote-section'); } // 拖文件进来时认出远程那一段从哪开始
      if (open) { walkRemote(item.root, 1, rows); }
    });
  }

  function walkRemote(marker, depth, rows) {
    var state = remote.dirs[marker];
    if (!state || !state.entries) {
      rows.push(indentRow(state && state.error ? state.error : '加载中…', depth - 1));
      if (!state || (!state.loading && !state.error)) { loadRemoteDir(marker); }
      return;
    }
    if (!state.entries.length) { rows.push(indentRow('（空文件夹）', depth - 1)); }
    state.entries.forEach(function (item) {
      var isDir = item.type === 'directory';
      var open = isDir && Boolean(remote.expanded[item.path]);
      rows.push(fileRow(item, depth, isDir, open));
      if (open) { walkRemote(item.path, depth + 1, rows); }
    });
    if (state.truncated) { rows.push(indentRow('这个文件夹太大，只显示前 2000 项', depth - 1)); }
  }

  // 本地、各个远程目录收起了哪些，记在本机
  var folded = pref('local-files-folded', {}) || {};
  function setFolded(key, value) {
    if (value) { folded[key] = true; } else { delete folded[key]; }
    savePref('local-files-folded', folded);
  }

  function localHead(open) {
    function toggle() {
      if (files.query) { return; } // 筛选时一直展开
      setFolded('local:' + files.projectId, open);
      renderFileTree();
    }
    var project = files.project || {};
    return el('div', {
      class: 'lf-row lf-local-head', role: 'treeitem', tabindex: '0', 'aria-expanded': String(open), title: project.fullPath, style: 'padding-left:6px',
      onclick: toggle, onkeydown: function (event) { if (event.key === 'Enter') { toggle(); } },
    }, [
      el('span', { class: 'lf-caret' }, [icon('chevron', open ? 'open' : '')]),
      icon('folder', 'lf-kind'),
      el('span', { class: 'lf-label' }, [el('b', { text: '本地' }), ' ' + (project.displayName || String(project.fullPath || '').split('/').pop())]),
    ]);
  }

  function remoteHead(item, open) {
    function toggle() {
      remote.collapsed[item.id] = open;
      setFolded('remote:' + item.id, open);
      renderFileTree();
    }
    function removeRemote() {
      send('POST', '/__local/remotes/remove', { projectId: files.projectId, id: item.id }).then(function (result) {
        toast(result.ok ? '已移除远程目录' : errorText(result, '移除失败'));
        loadRemotes();
      });
    }
    var remove = dangerBtn('', '移除?', { icon: 'close', cls: 'lf-reveal lf-remove', title: '从这个项目移除（不会删除远程文件）' }, removeRemote);
    function refreshRemote() {
      remote.collapsed[item.id] = false;
      setFolded('remote:' + item.id, false);
      Object.keys(remote.dirs).forEach(function (marker) { if (remoteOf(marker) === item) { remote.dirs[marker].error = null; loadRemoteDir(marker); } });
      if (!remote.dirs[item.root]) { loadRemoteDir(item.root); }
    }
    function ssh() { if (L.side) { closeFilesDrawer(); L.side.ssh(item.host, item.path); } }
    return el('div', {
      class: 'lf-row lf-remote-head', 'data-remote': '1', role: 'treeitem', tabindex: '0', 'aria-expanded': String(open),
      title: item.host + ':' + item.path, style: 'padding-left:6px',
      onclick: toggle,
      onkeydown: function (event) { if (event.key === 'Enter') { toggle(); } },
    }, [
      el('span', { class: 'lf-caret' }, [icon('chevron', open ? 'open' : '')]),
      icon('server', 'lf-kind'),
      el('span', { class: 'lf-label' }, [el('b', { text: item.host }), ':' + shortRemotePath(item.path)]),
    ].concat(noHover() ? [moreButton(item.host + ':' + shortRemotePath(item.path), function () {
      return [
        { icon: 'terminal', label: '在这里开一个 SSH 终端', action: ssh },
        { icon: 'refresh', label: '刷新这个远程目录', action: refreshRemote },
        { icon: 'close', label: '从这个项目移除', sub: '不会删除远程文件', danger: '再点一次移除', action: removeRemote },
      ];
    })] : [
      btn('', { icon: 'terminal', cls: 'lf-reveal', title: '在这里开一个 SSH 终端', onclick: ssh }),
      btn('', { icon: 'refresh', cls: 'lf-reveal', title: '刷新这个远程目录', onclick: refreshRemote }),
      remove,
    ]));
  }

  function shortRemotePath(value) {
    var parts = String(value).split('/');
    return parts.length > 4 ? '…/' + parts.slice(-2).join('/') : value;
  }

  function activateRemote(item, isDir) {
    if (isDir) {
      remote.expanded[item.path] = !remote.expanded[item.path];
      renderFileTree();
      return;
    }
    files.selected = item.path;
    if (openFileInEditor(item.path)) {
      closeFilesDrawer();
    }
    renderFileTree();
  }

  // ----- 添加远程目录的表单（放在目录上面，不随目录重画） -----
  function openRemoteForm() {
    if (remote.unsupported) { toast('重启 launcher 后才能使用远程目录'); return; }
    remote.form = remote.form || { host: '', path: '', busy: false, error: null };
    renderRemoteForm(true);
  }

  function closeRemoteForm() {
    remote.form = null;
    renderRemoteForm();
  }

  function renderRemoteForm(focus) {
    var box = document.querySelector('#local-files .lf-remote-form');
    if (!box) { return; }
    var form = remote.form;
    box.hidden = !form;
    if (!form) { box.replaceChildren(); return; }
    var hostInput = el('input', {
      type: 'text', class: 'lf-input', placeholder: '服务器：~/.ssh/config 里的别名', list: 'lf-ssh-hosts', 'aria-label': '服务器',
      autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
      oninput: function () { form.host = hostInput.value; },
      onkeydown: keys,
    });
    var pathInput = el('input', {
      type: 'text', class: 'lf-input', placeholder: '远程目录：~/project 或 /data/xxx', 'aria-label': '远程目录',
      autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
      oninput: function () { form.path = pathInput.value; },
      onkeydown: keys,
    });
    hostInput.value = form.host;
    pathInput.value = form.path;
    function keys(event) {
      if (event.key === 'Enter') { submit(); }
      if (event.key === 'Escape') { closeRemoteForm(); }
    }
    function submit() {
      if (form.busy) { return; }
      if (!form.host.trim() || !form.path.trim()) { form.error = '服务器和目录都要填'; renderRemoteForm(); return; }
      form.busy = true;
      form.error = null;
      renderRemoteForm();
      send('POST', '/__local/remotes', { projectId: files.projectId, host: form.host.trim(), path: form.path.trim() }).then(function (result) {
        form.busy = false;
        if (remote.form !== form) { return; }
        if (!result.ok) {
          form.error = errorText(result, '添加失败');
          renderRemoteForm();
          return;
        }
        var added = result.body && result.body.remote;
        if (added) { remote.collapsed[added.id] = false; }
        closeRemoteForm();
        toast('已添加 ' + (added ? added.host + ':' + added.path : '远程目录'));
        loadRemotes();
      });
    }
    box.replaceChildren.apply(box, [ // replaceChildren 会把 null 当成文字“null”
      el('div', { class: 'lf-form-title', text: '添加远程 SSH 目录' }),
      hostInput,
      el('datalist', { id: 'lf-ssh-hosts' }, remote.hosts.map(function (host) { return el('option', { value: host }); })),
      pathInput,
      form.error ? el('p', { class: 'lf-form-error', text: form.error }) : null,
      el('p', { class: 'lf-form-hint', text: '用本机的 ssh 配置连接，需要能免密码登录（配好密钥）。只保存在这台电脑上。' }),
      el('div', { class: 'lf-form-actions' }, [
        btn(form.busy ? '正在连接…' : '添加', { cls: 'primary', onclick: submit }),
        btn('取消', { onclick: closeRemoteForm }),
      ]),
    ].filter(Boolean));
    if (focus) { (form.host ? pathInput : hostInput).focus(); }
  }

  function sortItems(items) {
    return items.slice().sort(function (a, b) {
      if ((a.type === 'directory') !== (b.type === 'directory')) { return a.type === 'directory' ? -1 : 1; }
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
  }

  function renderFileTree() {
    var panel = document.getElementById('local-files');
    if (!panel) { return; }
    var container = panel.querySelector('.lf-tree');
    files.rendered = container;
    var searching = Boolean(files.query);
    var dirs = currentDirs();
    var rows = [];
    var truncated = false;
    var withRemotes = remote.projectId === files.projectId && remote.list.length > 0;
    var localOpen = !withRemotes || searching || !folded['local:' + files.projectId];
    var base = withRemotes ? 1 : 0; // 有远程目录时本地这一段也收在自己的标题下面
    if (withRemotes) { rows.push(localHead(localOpen)); }
    function note(text, depth) {
      rows.push(depth == null ? el('p', { class: 'lf-empty', text: text }) : indentRow(text, depth));
    }
    function walk(list, depth) {
      sortItems(list).forEach(function (item) {
        if (rows.length >= MAX_ROWS) { truncated = true; return; }
        var isDir = item.type === 'directory';
        var open = isDir && (searching ? Boolean(item.forceOpen) : Boolean(files.expanded[item.path]));
        rows.push(fileRow(item, depth, isDir, open));
        if (!open) { return; }
        if (searching) { walk(item.children || [], depth + 1); return; }
        var state = dirs[item.path];
        if (state && state.entries) {
          if (!state.entries.length) { note('（空文件夹）', depth); }
          walk(state.entries, depth + 1);
          if (state.truncated) { note('这个文件夹太大，只显示前 2000 项，其余的用上面的筛选找', depth); }
        } else {
          note(state && state.error ? state.error : files.legacy ? '重启 launcher 后才能打开这个文件夹' : '加载中…', depth);
          if (!files.legacy && (!state || (!state.loading && !state.error))) { loadDir(files.projectId, item.path); }
        }
      });
    }
    if (!localOpen) {
      // 收起来了
    } else if (searching) {
      var search = files.search;
      if (search && search.matches) {
        var matched = matchTree(search.matches, search.root || (files.project && files.project.fullPath));
        walk(matched, base);
        if (!matched.length) { note(search.loading ? '正在找…' : '没有匹配的文件'); }
        if (search.truncated) { note('匹配的太多或项目太大，只列出了一部分，多输几个字缩小范围'); }
        if (search.partial) { note('重启 launcher 后才能在整个项目里找，现在只找了点开过的文件夹'); }
      } else {
        note(search && search.error ? search.error : '正在找…');
      }
    } else {
      var root = dirs[ROOT_DIR];
      if (root && root.entries) {
        walk(root.entries, base);
        if (!root.entries.length) { note('目录是空的'); }
        if (root.truncated) { note('这个文件夹太大，只显示前 2000 项，其余的用上面的筛选找'); }
      } else {
        note(root && root.error ? root.error : '加载中…');
      }
    }
    if (truncated) { note('显示的项太多，只画了前 ' + MAX_ROWS + ' 项，收起一些文件夹或用上面的筛选'); }
    if (withRemotes) { remoteRows(rows); }
    var scroll = container.scrollTop;
    container.replaceChildren.apply(container, rows);
    container.scrollTop = scroll;
  }

  function fileRow(item, depth, isDir, open) {
    return el('div', {
      class: 'lf-row' + (isDir ? ' dir' : '') + (item.hidden ? ' ignored' : '') + (files.selected === item.path ? ' selected' : ''),
      role: 'treeitem', tabindex: '0', 'aria-expanded': isDir ? String(open) : null,
      'data-path': item.path, 'data-dir': isDir ? '1' : null, 'data-remote': item.remote ? '1' : null, // 拖文件进来时用
      title: (item.remote ? remoteTitle(item.path) : item.path) + (item.hidden ? '\n被 .gitignore 忽略' : ''),
      style: 'padding-left:' + (6 + depth * 14) + 'px',
      draggable: item.remote ? null : 'true',
      ondragstart: item.remote ? null : function (event) { startPathDrag(event, item.path); },
      onclick: function () { if (item.remote) { activateRemote(item, isDir); } else { activateFile(item, isDir); } },
      onkeydown: function (event) {
        if (event.key === 'Enter') { if (item.remote) { activateRemote(item, isDir); } else { activateFile(item, isDir); } }
      },
    }, [
      el('span', { class: 'lf-caret' }, isDir ? [icon('chevron', open ? 'open' : '')] : []),
      icon(isDir ? 'folder' : 'file', 'lf-kind'),
      el('span', { class: 'lf-label', text: item.name }),
      IS_LOCAL && !item.remote ? btn('', {
        icon: 'reveal', cls: 'lf-reveal', title: '在 Finder 中显示',
        onclick: function () { openInFinder(files.projectId, item.path); },
      }) : null,
    ]);
  }

  function activateFile(item, isDir) {
    if (isDir) {
      if (files.query) { return; } // 筛选时目录都是展开的
      files.expanded[item.path] = !files.expanded[item.path];
      // 读过的先显示，再读一遍新的；没读过的在 renderFileTree 里读
      var state = currentDirs()[item.path];
      if (files.expanded[item.path] && state && state.entries && !files.legacy) { loadDir(files.projectId, item.path); }
      renderFileTree();
      return;
    }
    files.selected = item.path;
    // 很大的文件编辑器要整个读进来，会卡住，改成在新标签页里按需读（见 path-links.js）
    if ((L.previewLarge && L.previewLarge(item)) || openFileInEditor(item.path)) {
      closeFilesDrawer();
    }
    renderFileTree();
  }

  // 手机上原来的菜单按钮会打开项目侧栏，改成打开文件目录。
  function interceptMenuButton() {
    function handler(event) {
      var target = event.target.closest && event.target.closest('.pwa-menu-button');
      if (!target || !tabs.loggedIn) { return; }
      event.preventDefault();
      event.stopPropagation();
      if (event.type === 'touchend' || !handler.fromTouch) {
        files.drawerOpen = true;
        syncFiles();
        renderTabs();
      }
      handler.fromTouch = event.type === 'touchend';
      setTimeout(function () { handler.fromTouch = false; }, 600);
    }
    document.addEventListener('touchend', handler, true);
    document.addEventListener('click', handler, true);
  }

  // ================= 把文件拖进 Shell =================
  // 和原生终端一样，拖进来就输入文件路径（多个用空格隔开，特殊字符加反斜杠）。按“粘贴”输入，
  // Claude Code 会把图片路径识别成图片附件。
  // - 从左边文件目录拖：直接用文件的路径。
  // - 从 Finder、桌面等处拖：浏览器拿不到原路径，复制到当前项目的文件夹（根目录，同名时加编号），输入复制后的路径。
  // - 拖进来的是文字：原样输入。
  // 拖到页面别处的文件一律拦下，免得浏览器直接打开文件、离开页面。
  var PATH_TYPE = 'application/x-cloudcli-path';

  function startPathDrag(event, filePath) {
    event.dataTransfer.setData(PATH_TYPE, filePath);
    event.dataTransfer.setData('text/plain', filePath);
    event.dataTransfer.effectAllowed = 'copy';
  }

  function dragTypes(dataTransfer) {
    return Array.prototype.slice.call((dataTransfer && dataTransfer.types) || []);
  }

  function terminalAt(target) {
    var term = target && target.closest ? target.closest('.xterm') : null;
    return term && term.closest(WORKSPACE) ? term : null;
  }

  function escapePath(value) {
    return value.replace(/[^A-Za-z0-9_\-.,\/:@%+=\u0080-\uffff]/g, '\\$&');
  }

  // 按粘贴输入：xterm 会按终端当前的模式加上括号粘贴标记，再交给 Shell 发出去。
  function pasteIntoTerminal(term, text) {
    var textarea = term.querySelector('.xterm-helper-textarea');
    if (!textarea || !text) { return false; }
    var data = new DataTransfer();
    data.setData('text/plain', text);
    textarea.focus();
    textarea.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    return true;
  }

  // 用 XMLHttpRequest 是为了知道传了多少（fetch 不给上传进度）。
  function uploadFile(file, projectId, onProgress, name) {
    return new Promise(function (resolve, reject) {
      var request = new XMLHttpRequest();
      request.open('POST', '/__local/upload?projectId=' + enc(projectId) + '&name=' + enc(name || file.name));
      request.setRequestHeader('authorization', 'Bearer ' + authToken());
      request.setRequestHeader('content-type', 'application/octet-stream');
      request.responseType = 'json';
      if (onProgress) {
        request.upload.onprogress = function (event) { if (event.lengthComputable) { onProgress(event.loaded / event.total); } };
      }
      request.onload = function () {
        var body = request.response || {};
        if (request.status >= 200 && request.status < 300 && body.path) { resolve(body.path); } else { reject(new Error(body.error || '上传失败')); }
      };
      request.onerror = request.onabort = function () { reject(new Error('上传中断，请重试')); };
      request.send(file);
    });
  }

  // ================= 手机：拍照、选照片、选文件 =================
  // 手机上没法拖放，在顶栏右边放一个按钮。和拖进终端一样：传到当前项目的文件夹，再把路径输入终端，Claude 会附上图片。
  var touchQuery = window.matchMedia('(any-pointer: coarse)');
  var sending = { busy: false, text: '' };
  var SHELL_WAIT_MS = 15000;
  var PICKERS = [
    { label: '拍照', icon: 'camera', accept: 'image/*', capture: 'environment' },
    // 只列 Claude 认识的格式，iPhone 会把 HEIC 照片自动转成 JPEG
    { label: '选照片', icon: 'image', accept: 'image/jpeg,image/png,image/webp,image/gif', multiple: true },
    { label: '选文件', icon: 'file', multiple: true },
  ];

  function syncUploadButton() {
    var button = document.querySelector('#local-tabs .lt-upload');
    if (!button) { return; }
    var unusable = !touchQuery.matches || home.open || !filesProject();
    button.hidden = unusable || document.documentElement.classList.contains('local-reading'); // 阅读视图有自己的按钮，菜单还是这一个
    button.disabled = sending.busy;
    var label = button.querySelector('.lt-upload-text');
    if (label.textContent !== sending.text) { label.textContent = sending.text; }
    var menu = document.getElementById('local-upload-menu');
    if (unusable && !(menu && menu.dataset.reader)) { closeUploadMenu(); } // 阅读视图开的菜单电脑上也能用
  }

  function closeUploadMenu() {
    var node = document.getElementById('local-upload-menu');
    if (node) { node.remove(); }
  }

  // deliver(paths)：传完后把路径交给它（阅读视图放进自己的输入框），不给就直接输入终端。place 是菜单的位置。
  function toggleUploadMenu(deliver, place, refer) {
    if (document.getElementById('local-upload-menu')) { closeUploadMenu(); return; }
    var pickers = PICKERS.filter(function (picker) { return touchQuery.matches || !picker.capture; }); // 电脑上没有拍照
    var menu = el('div', { id: 'local-upload-menu', class: 'lh-menu', role: 'menu', 'aria-label': '传照片或文件' }, pickers.map(function (picker) {
      return menuItem(picker.label, { icon: picker.icon, onclick: function () { closeUploadMenu(); pick(picker, deliver); } });
    }).concat(refer ? [menuItem('引用会话', { icon: 'chat', onclick: function () { closeUploadMenu(); refer(); } })] : []));
    if (deliver) { menu.dataset.reader = '1'; }
    if (place) { Object.keys(place).forEach(function (name) { menu.style[name] = place[name]; }); }
    document.body.appendChild(menu);
  }

  function pick(picker, deliver) {
    var old = document.getElementById('local-upload-input');
    if (old) { old.remove(); } // 上次取消了选择的
    var input = el('input', {
      type: 'file', id: 'local-upload-input', accept: picker.accept, capture: picker.capture, multiple: picker.multiple, style: 'display: none;',
    });
    input.addEventListener('change', function () {
      var list = Array.prototype.slice.call(input.files || []);
      input.remove();
      if (list.length) { sendFiles(list, deliver); }
    });
    document.body.appendChild(input); // 不在页面里的话，iPhone 有时收不到 change
    input.click();
  }

  // 手机拍的照片都叫 image.jpg，改成带时间的名字，免得全是 image (1).jpg。
  function uploadName(file) {
    var match = /^(?:image|photo|capture|video)\.([a-z0-9]+)$/i.exec(file.name || '');
    if (!match && file.name) { return file.name; }
    var now = new Date();
    function two(value) { return String(value).padStart(2, '0'); }
    return 'photo-' + now.getFullYear() + two(now.getMonth() + 1) + two(now.getDate()) + '-' + two(now.getHours()) + two(now.getMinutes()) + two(now.getSeconds())
      + '.' + (match ? match[1].toLowerCase() : (file.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg'));
  }

  function sendFiles(list, deliver) {
    var project = filesProject() || currentProject();
    if (!project || sending.busy) { toast(project ? '上一批还没传完' : '没找到当前项目，不能传文件'); return; }
    var projectId = project.projectId;
    var key = pageTabKey();
    var paths = [];
    function progress(index, part) {
      sending.text = (list.length > 1 ? (index + 1) + '/' + list.length + ' ' : '') + Math.floor(part * 100) + '%';
      syncUploadButton();
    }
    sending.busy = true;
    var failure = null;
    list.reduce(function (previous, file, index) {
      return previous.then(function () {
        progress(index, 0);
        return uploadFile(file, projectId, function (part) { progress(index, part); }, uploadName(file)).then(function (saved) { paths.push(saved); });
      });
    }, Promise.resolve()).catch(function (error) { failure = error.message || '上传失败'; }).then(function () {
      sending.busy = false;
      sending.text = '';
      syncUploadButton();
      if (files.projectId === projectId) { loadFiles(); }
      if (!paths.length) { toast(failure); return; }
      var done = failure ? '传了 ' + paths.length + ' 个，其余失败：' + failure : paths.length === 1 ? '已上传' : '已上传 ' + paths.length + ' 个';
      if (deliver) { deliver(paths.map(escapePath)); if (failure) { toast(done); } return; } // 输入框上方会出现附件，不用再提示
      typePaths(paths, key, function (typed) { toast(done + (typed ? '并输入路径' : '；对话已切换或没连上，路径没有输入')); });
    });
  }

  // 开相机时网页在后台，终端可能断线，等它连上再输入。中途切到别的对话就不输入，免得发错地方。
  function typePaths(paths, key, then) {
    var until = Date.now() + SHELL_WAIT_MS;
    (function attempt() {
      if (home.open || pageTabKey() !== key || workspaceTab() !== 'shell') { then(false); return; }
      var term = Array.prototype.filter.call(document.querySelectorAll(WORKSPACE + ' .xterm'), function (node) { return node.offsetWidth > 0; })[0];
      if (term && L.shellConnected()) { then(pasteIntoTerminal(term, paths.map(escapePath).join(' ') + ' ')); return; }
      if (Date.now() > until) { then(false); return; }
      setTimeout(attempt, 300);
    })();
  }

  function markDropTarget(term) {
    var current = document.querySelector('.xterm.local-drop-over');
    if (current && current !== term) { current.classList.remove('local-drop-over'); }
    if (term) { term.classList.add('local-drop-over'); }
  }

  function dropIntoTerminal(term, dataTransfer) {
    var types = dragTypes(dataTransfer);
    if (types.indexOf(PATH_TYPE) !== -1) {
      pasteIntoTerminal(term, escapePath(dataTransfer.getData(PATH_TYPE)) + ' ');
      return;
    }
    if (types.indexOf('Files') === -1) {
      pasteIntoTerminal(term, dataTransfer.getData('text/plain'));
      return;
    }
    // 网页在这台 Mac 上打开、从 Finder 拖来的：直接输入原来的路径，不复制（文件夹也行）。
    var original = L.dragFilePaths ? L.dragFilePaths(dataTransfer) : Promise.resolve([]);
    // 拖放事件结束后 items 就不能读了，先把文件取出来；文件夹传不了，跳过。
    var list = [];
    var folders = 0;
    var items = dataTransfer.items || [];
    for (var i = 0; i < dataTransfer.files.length; i += 1) {
      var entry = items[i] && items[i].webkitGetAsEntry ? items[i].webkitGetAsEntry() : null;
      if (entry && entry.isDirectory) { folders += 1; } else { list.push(dataTransfer.files[i]); }
    }
    original.then(function (paths) {
      if (paths.length) { pasteIntoTerminal(term, paths.map(escapePath).join(' ') + ' '); return; }
      uploadDropped(term, list, folders);
    });
  }

  function uploadDropped(term, list, folders) {
    if (folders) { toast('文件夹不能拖进来，只输入了文件'); }
    if (!list.length) { return; }
    var project = filesProject() || currentProject();
    if (!project) { toast('没找到当前项目，不能复制文件'); return; }
    var projectId = project.projectId;
    toast('正在复制 ' + list.length + ' 个文件到项目文件夹…');
    var paths = [];
    function finish() {
      if (paths.length) { pasteIntoTerminal(term, paths.map(escapePath).join(' ') + ' '); }
      if (files.projectId === projectId) { loadFiles(); } // 文件目录里马上能看到
    }
    list.reduce(function (previous, file) {
      return previous.then(function () { return uploadFile(file, projectId).then(function (saved) { paths.push(saved); }); });
    }, Promise.resolve()).then(function () {
      finish();
      toast(list.length === 1 ? '已复制到项目文件夹并输入路径' : '已复制 ' + list.length + ' 个文件到项目文件夹并输入路径');
    }).catch(function (error) {
      finish();
      toast(error.message || '复制失败');
    });
  }

  // ================= 从外面把文件拖进左边文件目录 =================
  // 拖到文件夹上：放进那个文件夹；拖到文件上：放进它所在的文件夹；拖到空白处：放进项目根目录。
  // 在收起的文件夹上停一会儿会自动展开（和 Finder 一样）。拖进来的文件夹连同里面的子文件夹一起复制。
  // 同名文件不覆盖，改名为“名字 (1).扩展名”；同名文件夹合并进去。远程（SSH）目录不支持。
  var MAX_DROP_FILES = 5000;
  var DROP_JUNK = { '.DS_Store': true };
  var fileDrop = { node: null, hoverDir: null, hoverAt: 0 };

  // 鼠标下面是文件目录的哪里：{ dir（'' 是项目根目录）, node（高亮哪个） }，远程的是 { remote: true }，不在目录上是 null。
  function filesDropTarget(target) {
    var tree = target && target.closest ? target.closest('#local-files .lf-tree') : null;
    if (!tree || !files.projectId) { return null; }
    var row = target.closest('.lf-row');
    if (row && row.dataset.remote) { return { remote: true, node: row }; }
    if (row && row.dataset.path) {
      if (row.dataset.dir) { return { dir: row.dataset.path, node: row }; }
      var parent = row.dataset.path.slice(0, row.dataset.path.lastIndexOf('/'));
      var parentRow = Array.prototype.find.call(tree.querySelectorAll('.lf-row[data-dir]'), function (node) { return node.dataset.path === parent; });
      if (parentRow) { return { dir: parent, node: parentRow }; }
      return { dir: parent === (files.project && files.project.fullPath) ? '' : parent, node: tree };
    }
    // 远程那一段里的提示（“加载中…”等）也不收
    var remoteStart = tree.querySelector('.lf-remote-section');
    var node = target.closest('.lf-tree > *');
    if (remoteStart && node && (node === remoteStart || remoteStart.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) {
      return { remote: true, node: null };
    }
    return { dir: '', node: tree };
  }

  function markFilesDrop(target) {
    var node = target && !target.remote ? target.node : null;
    if (fileDrop.node && fileDrop.node !== node) { fileDrop.node.classList.remove('lf-drop'); }
    if (node) { node.classList.add('lf-drop'); }
    fileDrop.node = node;
    // 在收起的文件夹上停 700 毫秒就展开它
    var dir = target && !target.remote && target.dir && !files.query && target.node && target.node.dataset && target.node.dataset.dir ? target.dir : null;
    if (dir !== fileDrop.hoverDir) {
      fileDrop.hoverDir = dir;
      fileDrop.hoverAt = Date.now();
    } else if (dir && !files.expanded[dir] && Date.now() - fileDrop.hoverAt > 700) {
      files.expanded[dir] = true;
      renderFileTree();
      fileDrop.node = null; // 重画后原来的行没了，下一次 dragover 会高亮新的
    }
  }

  // 拖进来的东西展开成文件列表：[{ file, sub（在拖进来的文件夹里的相对路径，'' 是直接拖进来的文件） }]。
  // entries 要在 drop 事件里同步取出来，之后就读不到了。
  function droppedEntries(dataTransfer) {
    var items = Array.prototype.slice.call(dataTransfer.items || []);
    var entries = items.map(function (item) { return item.kind === 'file' && item.webkitGetAsEntry ? item.webkitGetAsEntry() : null; });
    if (entries.length && entries.every(Boolean)) { return { entries: entries }; }
    return { files: Array.prototype.slice.call(dataTransfer.files || []) }; // 浏览器不支持 entries：只能拿文件
  }

  function collectDropped(dropped) {
    var out = [];
    var state = { failed: 0, truncated: false };
    if (dropped.files) {
      dropped.files.forEach(function (file) { out.push({ file: file, sub: '' }); });
      return Promise.resolve({ list: out.slice(0, MAX_DROP_FILES), failed: 0, truncated: out.length > MAX_DROP_FILES });
    }
    function walk(entry, sub) {
      if (out.length >= MAX_DROP_FILES) { state.truncated = true; return Promise.resolve(); }
      if (entry.isFile) {
        if (DROP_JUNK[entry.name]) { return Promise.resolve(); }
        return new Promise(function (resolve) {
          entry.file(function (file) { out.push({ file: file, sub: sub }); resolve(); }, function () { state.failed += 1; resolve(); });
        });
      }
      if (!entry.isDirectory) { return Promise.resolve(); }
      var childSub = sub ? sub + '/' + entry.name : entry.name;
      var reader = entry.createReader();
      return new Promise(function (resolve) {
        // readEntries 一次只给一批，读到空为止
        (function next() {
          reader.readEntries(function (batch) {
            if (!batch.length) { resolve(); return; }
            batch.reduce(function (previous, child) {
              return previous.then(function () { return walk(child, childSub); });
            }, Promise.resolve()).then(next);
          }, function () { state.failed += 1; resolve(); });
        })();
      });
    }
    return dropped.entries.reduce(function (previous, entry) {
      return previous.then(function () { return walk(entry, ''); });
    }, Promise.resolve()).then(function () {
      return { list: out, failed: state.failed, truncated: state.truncated };
    });
  }

  function uploadInto(item, projectId, dir) {
    var url = '/__local/files-upload?projectId=' + enc(projectId) + '&name=' + enc(item.file.name)
      + (dir ? '&dir=' + enc(dir) : '') + (item.sub ? '&sub=' + enc(item.sub) : '');
    return fetch(url, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + authToken(), 'content-type': 'application/octet-stream' },
      body: item.file,
    }).then(function (response) {
      return response.json().catch(function () { return null; }).then(function (body) {
        if (response.ok && body && body.path) { return body.path; }
        // 老 launcher 没有这个地址：请求落到主程序，返回的不是我们的 JSON
        throw new Error(body && body.error ? body.error : '重启 launcher 后才能把文件拖进文件目录');
      });
    }, function () { throw new Error('连不上服务器'); });
  }

  function dropIntoFiles(target, dataTransfer) {
    if (target.remote) { toast('远程目录还不支持拖文件进去'); return; }
    var projectId = files.projectId;
    var dir = target.dir;
    var place = dir ? dir.slice(dir.lastIndexOf('/') + 1) : '项目根目录';
    var dropped = droppedEntries(dataTransfer);
    collectDropped(dropped).then(function (found) {
      var list = found.list;
      if (!list.length) { toast(found.failed ? '读不到拖进来的文件' : '没有可复制的文件（空文件夹不会复制）'); return; }
      if (dir) { files.expanded[dir] = true; }
      var done = 0;
      var saved = [];
      var errors = [];
      toast('正在复制到 ' + place + '：0/' + list.length);
      // 同时传 3 个；一个都传不上（比如 launcher 没重启）就不再继续
      var queue = list.slice();
      function worker() {
        var item = queue.shift();
        if (!item) { return Promise.resolve(); }
        return uploadInto(item, projectId, dir).then(function (savedPath) {
          saved.push(savedPath);
        }, function (error) {
          errors.push(error.message || '复制失败');
          if (!saved.length && errors.length >= 3) { queue.length = 0; }
        }).then(function () {
          done += 1;
          if (list.length > 1) { toast('正在复制到 ' + place + '：' + done + '/' + list.length); }
          return worker();
        });
      }
      Promise.all([worker(), worker(), worker()]).then(function () {
        if (files.projectId === projectId) {
          if (saved.length === 1) { files.selected = saved[0]; }
          loadFiles();
        }
        var text = saved.length ? '已复制 ' + saved.length + ' 个文件到 ' + place : '复制失败';
        if (errors.length) { text += (saved.length ? '，' + errors.length + ' 个失败' : '') + '：' + errors[0]; }
        if (found.truncated) { text += '（一次最多 ' + MAX_DROP_FILES + ' 个文件，其余的没有复制）'; }
        if (found.failed) { text += '（' + found.failed + ' 项读不到）'; }
        toast(text);
      });
    });
  }

  // 在 Finder 里复制（Cmd+C）文件后，点一下左边文件目录再 Cmd+V：像 Finder 粘贴一样复制进去。
  // 点在文件夹上就放进那个文件夹，点在文件上放进它所在的文件夹，点空白处放到项目根目录。
  // 浏览器不给路径，由 launcher 读这台 Mac 的剪贴板直接复制（见 clipboard-files.mjs），所以只在本机打开时有用。
  // 点的时候就记下目标文件夹：点文件夹会展开它，目录重画后点到的那一行已经不在页面上了。
  var filesPaste = { target: null, projectId: null };
  function installFilesPaste() {
    document.addEventListener('pointerdown', function (event) {
      var inTree = event.target && event.target.closest && event.target.closest('#local-files .lf-tree');
      filesPaste.target = inTree ? filesDropTarget(event.target) : null;
      filesPaste.projectId = files.projectId;
    }, true);
    document.addEventListener('paste', function (event) {
      var data = event.clipboardData;
      if (!IS_LOCAL || !data || Array.prototype.indexOf.call(data.types || [], 'Files') === -1) { return; }
      var active = document.activeElement;
      if (active && active !== document.body && (/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) || active.isContentEditable)) { return; }
      var target = filesPaste.projectId === files.projectId ? filesPaste.target : null;
      if (!target) { return; }
      event.preventDefault();
      event.stopPropagation();
      if (target.remote) { toast('远程目录还不支持粘贴文件'); return; }
      pasteIntoFiles(target.dir);
    }, true);
  }

  function pasteIntoFiles(dir) {
    var projectId = files.projectId;
    var place = dir ? dir.slice(dir.lastIndexOf('/') + 1) : '项目根目录';
    toast('正在粘贴到 ' + place + '…');
    send('POST', '/__local/files-paste', { projectId: projectId, dir: dir || '' }).then(function (result) {
      if (result.status === 404 && !(result.body && result.body.error)) { toast('要重启 launcher 才能粘贴复制的文件'); return; }
      if (!result.ok) { toast(errorText(result, '粘贴失败')); return; }
      var saved = (result.body && result.body.paths) || [];
      if (!saved.length) { toast('剪贴板里没有在 Finder 里复制的文件'); return; }
      if (files.projectId === projectId) {
        if (dir) { files.expanded[dir] = true; }
        if (saved.length === 1) { files.selected = saved[0]; }
        loadFiles();
      }
      toast('已粘贴 ' + saved.length + ' 项到 ' + place);
    });
  }

  function installTerminalDrop() {
    document.addEventListener('dragover', function (event) {
      var term = terminalAt(event.target);
      var types = dragTypes(event.dataTransfer);
      if (term && (types.indexOf('Files') !== -1 || types.indexOf(PATH_TYPE) !== -1 || types.indexOf('text/plain') !== -1)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        markDropTarget(term);
        return;
      }
      markDropTarget(null);
      // 从外面（Finder 等）拖进左边文件目录
      var filesTarget = types.indexOf('Files') !== -1 ? filesDropTarget(event.target) : null;
      markFilesDrop(filesTarget);
      if (filesTarget) {
        event.preventDefault();
        event.dataTransfer.dropEffect = filesTarget.remote ? 'none' : 'copy';
        return;
      }
      if (types.indexOf('Files') !== -1) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'none';
      }
    }, true);
    document.addEventListener('dragleave', function (event) {
      if (!event.relatedTarget || !terminalAt(event.relatedTarget)) { markDropTarget(null); }
      if (!event.relatedTarget || !filesDropTarget(event.relatedTarget)) { markFilesDrop(null); }
    }, true);
    document.addEventListener('dragend', function () { markDropTarget(null); markFilesDrop(null); }, true);
    document.addEventListener('drop', function (event) {
      markDropTarget(null);
      markFilesDrop(null);
      var term = terminalAt(event.target);
      var filesTarget = !term && dragTypes(event.dataTransfer).indexOf('Files') !== -1 ? filesDropTarget(event.target) : null;
      if (term) {
        event.preventDefault();
        event.stopPropagation();
        dropIntoTerminal(term, event.dataTransfer);
      } else if (filesTarget) {
        event.preventDefault();
        event.stopPropagation();
        dropIntoFiles(filesTarget, event.dataTransfer);
      } else if (dragTypes(event.dataTransfer).indexOf('Files') !== -1) {
        event.preventDefault();
      }
    }, true);
  }

  // ================= 样式 =================

  function installStyle() {
    var style = document.createElement('style');
    style.id = 'local-workspace-style';
    style.textContent = [
      ':root { --local-tabs-h: calc(38px + env(safe-area-inset-top, 0px)); --local-files-w: 280px; }',
      // Claude 的配色：米白/暖灰底、陶土橙强调色，和阅读视图（reader.js）、终端底色（ui.js）一致。
      // 主程序的颜色都从这些变量来（shadcn 的写法：色相 饱和度 亮度），这里盖掉它 :root 和 .dark 里的值。
      // 深色：外框和侧栏 #1f1e1d，主区域 #262624，弹出层、按钮 #30302e。浅色：外框 #f5f4ed，主区域 #faf9f5，弹出层白色。
      'html:root { --background: 52.5 28.6% 94.5%; --foreground: 60 2.6% 7.6%; --card: 48 33.3% 97.1%; --card-foreground: 60 2.6% 7.6%;',
      '  --popover: 0 0% 100%; --popover-foreground: 60 2.6% 7.6%; --primary: 15.1 55.6% 52.4%; --primary-foreground: 0 0% 100%;',
      '  --secondary: 48 25% 92.2%; --secondary-foreground: 60 2.5% 23.3%; --muted: 48 25% 92.2%; --muted-foreground: 51.4 3.1% 43.7%;',
      '  --accent: 48 25% 92.2%; --accent-foreground: 60 2.5% 23.3%; --border: 50 20.7% 88.6%; --input: 50.8 16.5% 84.5%; --ring: 15.1 55.6% 52.4%;',
      '  --nav-glass-bg: 52.5 28.6% 94.5% / .7; --nav-tab-glow: 15.1 55.6% 52.4% / .18; --nav-tab-ring: 15.1 55.6% 52.4% / .1;',
      '  --nav-float-ring: 50 20.7% 88.6% / .5; --nav-divider-color: 50 20.7% 88.6% / .5; --nav-input-bg: 48 25% 92.2% / .5;',
      '  --nav-input-focus-ring: 15.1 55.6% 52.4% / .22; }',
      'html.dark { --background: 30 3.3% 11.8%; --foreground: 51.4 25.9% 94.7%; --card: 60 2.7% 14.5%; --card-foreground: 51.4 25.9% 94.7%;',
      '  --popover: 60 2.1% 18.4%; --popover-foreground: 51.4 25.9% 94.7%; --primary: 14.8 63.1% 59.6%; --primary-foreground: 0 0% 100%;',
      '  --secondary: 60 2.1% 18.4%; --secondary-foreground: 51.4 25.9% 94.7%; --muted: 60 2.1% 18.4%; --muted-foreground: 45 6.3% 62.7%;',
      '  --accent: 60 2.1% 18.4%; --accent-foreground: 51.4 25.9% 94.7%; --border: 45 3.6% 22%; --input: 50 4.5% 25.9%; --ring: 14.8 63.1% 59.6%;',
      '  --nav-glass-bg: 60 2.7% 14.5% / .55; --nav-tab-glow: 14.8 63.1% 59.6% / .25; --nav-tab-ring: 14.8 63.1% 59.6% / .15;',
      '  --nav-float-ring: 45 3.6% 22% / .3; --nav-divider-color: 45 3.6% 22% / .5; --nav-input-bg: 60 2.1% 18.4% / .5;',
      '  --nav-input-focus-ring: 14.8 63.1% 59.6% / .25; }',
      // 手机上标签栏太小、不好点：加高，字和按钮都放大
      '@media (pointer: coarse) {',
      '  :root { --local-tabs-h: calc(48px + env(safe-area-inset-top, 0px)); }',
      '  html #local-tabs { font-size: 15px; gap: 6px; padding-left: 10px; padding-right: 10px; }',
      '  html #local-tabs > button { height: 38px; min-width: 40px; padding: 0 10px; justify-content: center; }',
      '  html #local-tabs > button .l-icon, html #local-tabs > button .lr-icon svg { width: 20px; height: 20px; }',
      '  html .lt-tab { height: 38px; padding: 0 4px 0 12px; gap: 8px; border-radius: 8px; }',
      '  html .lt-dot { width: 8px; height: 8px; }',
      '  html .lt-close { min-width: 32px; height: 32px; border-radius: 6px; }',
      '  html .lt-close .l-icon { width: 15px; height: 15px; }',
      '  html .lt-count { font-size: 12px; line-height: 19px; min-width: 20px; }',
      '  html #local-tabs .lt-upload { height: 38px; min-width: 40px; }',
      '}',
      // 工作区让出顶部（标签栏）和左边（文件目录）；原来的项目侧栏藏起来，它的弹窗（新建项目、设置）照常可用
      'html.local-tabs-on ' + WORKSPACE + ' { top: var(--local-tabs-h) !important; }',
      'html.local-files-docked ' + WORKSPACE + ' { left: var(--local-files-w) !important; }',
      'html.local-files-rail ' + WORKSPACE + ' { left: 40px !important; }',
      'html.local-tabs-on ' + WORKSPACE + ' > :first-child { display: none !important; }',
      // 原来的顶栏（项目名、会话名、手机上的菜单按钮）：标签栏都有了，不要
      'html.local-tabs-on ' + WORKSPACE + ' header.pwa-header-safe { display: none !important; }',
      // 工作区只用 Shell，右上角的标签页按钮（Shell、Source Control 等）都不要
      'html.local-tabs-on ' + WORKSPACE + ' [role="tablist"] { display: none !important; }',

      // CloudCLI 全局给按钮和 [role=button] 加了 transition: all .15s，div、span 也有颜色渐变。
      // 鼠标划过项目时，上一行的打开图标要等渐变结束才消失（visibility 也被渐变），看起来像残影。
      // 这里的界面全部去掉渐变，悬停效果立即生效。
      '#local-tabs *, #local-home *, #local-files *, #local-files-rail * { transition: none !important; }',

      '.l-icon { display: inline-flex; width: 16px; height: 16px; flex: none; }',
      '#local-open-terminal .l-icon { width: 14px; height: 14px; }',
      '.xterm.local-drop-over { outline: 2px dashed hsl(var(--primary)); outline-offset: -4px; }',
      '.l-icon svg { width: 100%; height: 100%; }',
      '.l-icon.starred { color: #eab308; }',
      '.l-icon.starred svg { fill: currentColor; }',
      '.l-btn { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 10px; border-radius: 7px;',
      '  font: 500 13px/1 system-ui, -apple-system, sans-serif; white-space: nowrap; cursor: pointer;',
      '  color: hsl(var(--foreground)); background: hsl(var(--card)); border: 1px solid hsl(var(--border)); }',
      '.l-btn:hover { background: hsl(var(--accent)); }',
      '.l-btn:focus-visible, .lt-tab:focus-visible, .lh-row:focus-visible, .lf-row:focus-visible,',
      '  .lh-chip:focus-visible { outline: 2px solid hsl(var(--ring)); outline-offset: 1px; }',
      '.l-btn.icon-only { width: 30px; padding: 0; justify-content: center; }',
      '.l-btn.small { height: 26px; font-size: 12px; padding: 0 8px; }',
      '.l-btn.primary { background: hsl(var(--primary)); color: hsl(var(--primary-foreground)); border-color: transparent; }',
      '.l-btn.primary:hover { filter: brightness(1.08); }',
      '.l-btn.accent { color: #b45309; border-color: #f59e0b80; background: #f59e0b14; }',
      '.l-btn.danger:hover { color: hsl(var(--destructive)); }',
      'button.local-exit-confirm > span { display: none; }',
      'button.local-exit-confirm::after { content: "Exit?"; }',
      '.l-btn.confirm { background: hsl(var(--destructive)) !important; color: hsl(var(--destructive-foreground)) !important;',
      '  border-color: transparent !important; width: auto !important; padding: 0 8px !important; font-size: 12px; }',

      // ----- 标签栏 -----
      // 手机上编辑器（预览）是全屏的，但盖不住标签栏，顶栏上的关闭等按钮会被挡住
      'html.local-tabs-on ' + WORKSPACE + ' .fixed.inset-0[class~="z-[9999]"] { top: var(--local-tabs-h); }',
      '#local-tabs { position: fixed; top: 0; left: 0; right: 0; height: var(--local-tabs-h); z-index: 45;',
      '  padding: env(safe-area-inset-top, 0px) 8px 0; display: flex; align-items: center; gap: 4px;',
      '  background: hsl(var(--background)); border-bottom: 1px solid hsl(var(--border));',
      '  font: 13px/1.3 system-ui, -apple-system, sans-serif; color: hsl(var(--foreground)); }',
      '#local-tabs > button { flex: none; height: 28px; padding: 0 8px; border-radius: 6px; border: 0; background: none;',
      '  color: hsl(var(--muted-foreground)); display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font: inherit; }',
      '#local-tabs > button:hover { background: hsl(var(--accent)); color: hsl(var(--foreground)); }',
      '#local-tabs > button.active { background: hsl(var(--accent)); color: hsl(var(--foreground)); }',
      '#local-tabs .lt-home.active { background: hsl(var(--primary)); color: hsl(var(--primary-foreground)); }',
      '#local-tabs > button[hidden] { display: none; }',
      '#local-tabs .lt-upload { margin-left: auto; min-width: 36px; height: 34px; }',
      // 手机顶栏：标签条换成当前对话的标题，点开切换
      '#local-tabs .lt-current { display: none; }',
      '@media (max-width: 767px) {',
      '  #local-tabs .lt-strip { display: none; }',
      '  #local-tabs .lt-current { flex: 1 1 auto; min-width: 0; height: 40px; display: flex; align-items: center; justify-content: center; gap: 7px;',
      '    padding: 0 8px; border: 0; border-radius: 10px; background: none; color: hsl(var(--foreground)); font: inherit; cursor: pointer; position: relative; }',
      '  #local-tabs .lt-current:active { background: hsl(var(--accent)); }',
      '  #local-tabs .lt-current .lt-dot[hidden] { display: none; }',
      '  .lt-cur-text { min-width: 0; display: flex; flex-direction: column; align-items: center; line-height: 1.2; }',
      '  .lt-cur-title { max-width: 100%; font-weight: 600; font-size: 15px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '  .lt-cur-proj { max-width: 100%; font-size: 11.5px; color: hsl(var(--muted-foreground)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '  .lt-cur-proj[hidden] { display: none; }',
      '  .lt-cur-arrow { width: 14px; height: 14px; transform: rotate(90deg); color: hsl(var(--muted-foreground)); }',
      '  .lt-cur-badge { flex: none; width: 8px; height: 8px; margin-left: -3px; border-radius: 50%; background: #3b82f6; }', // 箭头旁边：别的对话有动静
      '  .lt-cur-badge.waiting { background: #f59e0b; }',
      '  .lt-cur-badge[hidden] { display: none; }',
      '  html #local-tabs .lt-home-label { display: none; }',
      // 顶栏只留：左侧边栏、标题、右侧边栏。主页、搜索、切终端、传文件、用量点标题就有（switcherTools）；主页上右边是搜索
      '  html #local-tabs .lt-home, html #local-tabs .lt-reader, html #local-tabs .lt-upload, html #local-tabs .lt-usage, html:not(.local-home-on) #local-tabs .lt-search { display: none; }',
      '  #local-tabs > .lt-files, #local-tabs > .lt-side, #local-tabs > .lt-search { width: 46px; min-width: 46px; height: 42px; padding: 0; justify-content: center; }',
      '  #local-tabs > .lt-files .l-icon, #local-tabs > .lt-search .l-icon { width: 21px; height: 21px; }',
      '  #local-tabs > .lt-files[hidden] ~ .lt-current { margin-left: 46px; }', // 左边没有按钮时标题仍然居中
      '}',
      // 底部面板
      '.l-sheet-backdrop { position: fixed; inset: 0; z-index: 80; background: rgb(0 0 0 / 0); transition: background .2s; }',
      '.l-sheet-backdrop.open { background: rgb(0 0 0 / .4); }',
      '.l-sheet { position: fixed; left: 0; right: 0; bottom: 0; z-index: 81; max-height: calc(100dvh - var(--local-tabs-h, 48px) - 12px);',
      '  display: flex; flex-direction: column; border-radius: 16px 16px 0 0; background: hsl(var(--card)); color: hsl(var(--foreground));',
      '  box-shadow: 0 -8px 32px rgb(0 0 0 / .25); padding-bottom: env(safe-area-inset-bottom, 0px);',
      '  font: 15px/1.4 system-ui, -apple-system, "PingFang SC", sans-serif; transform: translateY(100%); transition: transform .22s cubic-bezier(.2,.8,.2,1); }',
      '.l-sheet.open { transform: none; }',
      '@media (min-width: 768px) { .l-sheet { left: 50%; right: auto; width: 440px; margin-left: -220px; } }',
      '.l-sheet-handle { flex: none; display: flex; justify-content: center; padding: 8px 0 2px; touch-action: none; }',
      '.l-sheet-handle span { width: 36px; height: 5px; border-radius: 3px; background: hsl(var(--muted-foreground) / .35); }',
      '.l-sheet-head { flex: none; display: flex; align-items: center; gap: 8px; padding: 2px 8px 8px 18px; touch-action: none; }',
      '.l-sheet-title { flex: 1; min-width: 0; font-weight: 600; font-size: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.l-sheet-x { width: 36px; height: 36px; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 50%;',
      '  background: hsl(var(--accent)); color: hsl(var(--muted-foreground)); cursor: pointer; }',
      '.l-sheet-body { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 10px 12px; }',
      '.l-sw-tools { display: flex; gap: 6px; padding: 2px 2px 8px; }',
      '.l-sw-tool { flex: 1 1 0; min-width: 0; height: 66px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; border: 0; border-radius: 14px;',
      '  background: hsl(var(--muted)); color: hsl(var(--foreground)); font: inherit; font-size: 13px; line-height: 1; cursor: pointer; }',
      '.l-sw-tool.active { color: hsl(var(--primary)); } .l-sw-tool:active { background: hsl(var(--accent)); }',
      '.l-sw-tool .l-icon, .l-sw-graphic svg { width: 21px; height: 21px; display: block; } .l-sw-graphic circle { fill: none; stroke: hsl(var(--border)); stroke-width: 3; } .l-sw-graphic .lu-fill { stroke: hsl(var(--primary)); stroke-linecap: round; transform: rotate(-90deg); transform-origin: center; }',
      '.l-sw-row { width: 100%; min-height: 56px; display: flex; align-items: center; gap: 12px; padding: 8px 12px; border: 0; border-radius: 12px;',
      '  background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }',
      '.l-sw-row.danger, .l-sw-row.danger > .l-icon { color: #c0392b; } .dark .l-sw-row.danger, .dark .l-sw-row.danger > .l-icon { color: #f08a75; }',
      '.l-sw-row.danger.confirm { justify-content: center; font-weight: 600; background: #c0392b; color: #fff; }',
      // 看起来小，点的范围往外多出一圈
      '.l-more { position: relative; flex: none; display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 30px; padding: 0; border: 0; border-radius: 8px;',
      '  background: none; color: hsl(var(--muted-foreground)); cursor: pointer; touch-action: manipulation; }',
      '.l-more::before { content: ""; position: absolute; inset: -7px -5px; }',
      '.l-more:active { background: hsl(var(--muted)); color: hsl(var(--foreground)); }',
      '.l-more .l-icon { width: 18px; height: 18px; }',
      '.lf-row .l-more { height: 26px; } .lf-row .l-more::before { inset: 0 -4px; }', // 行挨得近，别盖到上下两行
      '.l-sw-row:active { background: hsl(var(--accent)); }',
      '.l-sw-row.active { background: hsl(var(--accent)); }',
      '.l-sw-row .lt-dot { margin: 0 3px; }',
      '.l-sw-row > .l-icon { width: 20px; height: 20px; color: hsl(var(--muted-foreground)); }',
      '.l-sw-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }',
      '.l-sw-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.l-sw-sub { font-size: 12.5px; color: hsl(var(--muted-foreground)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.l-sw-group { display: flex; align-items: center; gap: 8px; margin-top: 10px; padding: 6px 4px 2px 12px; font-size: 12.5px; font-weight: 600;',
      '  color: hsl(var(--muted-foreground)); }',
      '.l-sw-group-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.l-sw-close { min-width: 36px; height: 32px; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 8px;',
      '  background: none; color: hsl(var(--muted-foreground)); cursor: pointer; font: inherit; font-size: 12px; }',
      '.l-sw-close.confirm { background: hsl(var(--destructive)); color: hsl(var(--destructive-foreground)); padding: 0 10px; }',
      '.l-sw-empty { padding: 20px 12px; text-align: center; color: hsl(var(--muted-foreground)); font-size: 14px; }',
      '#local-tabs .lt-upload-text:not(:empty) { margin-left: 4px; font-size: 12px; font-variant-numeric: tabular-nums; }',
      '#local-upload-menu { position: fixed; top: calc(var(--local-tabs-h) + 4px); right: 8px; z-index: 10000; min-width: 160px; }',
      '#local-upload-menu .lh-menu-item { height: 44px; font-size: 15px; }',
      '.lt-strip { flex: 1; min-width: 0; height: 100%; position: relative; display: flex;',
      '  margin-left: 2px; border-left: 1px solid hsl(var(--border)); }',
      '.lt-list { flex: 1; min-width: 0; display: flex; gap: 4px; overflow-x: auto; scrollbar-width: none; height: 100%; align-items: center;',
      '  padding-left: 4px; }',
      // 滚出去看不见的标签有新消息或在等你选择：边上的提示（见 updateTabEdges）
      '.lt-edge { position: absolute; top: 50%; transform: translateY(-50%); z-index: 1; height: 24px; padding: 0 6px;',
      '  display: inline-flex; align-items: center; gap: 4px; border-radius: 999px; cursor: pointer;',
      '  border: 1px solid hsl(var(--border)); background: hsl(var(--card)); color: hsl(var(--muted-foreground));',
      '  box-shadow: 0 1px 4px rgb(0 0 0 / .15); font: 11px/1 system-ui, -apple-system, sans-serif; font-variant-numeric: tabular-nums; }',
      '.lt-edge:hover { color: hsl(var(--foreground)); background: hsl(var(--accent)); }',
      '.lt-edge[hidden] { display: none; }',
      '.lt-edge.left { left: 4px; }',
      '.lt-edge.right { right: 4px; }',
      '.lt-edge-count:empty { display: none; }',
      '.lt-edge-arrow { width: 12px; height: 12px; }',
      '.lt-edge.left .lt-edge-arrow { transform: rotate(180deg); }',
      '.lt-list::-webkit-scrollbar { display: none; }',
      '.lt-tab { flex: none; max-width: 260px; height: 28px; display: flex; align-items: center; gap: 6px; padding: 0 4px 0 10px;',
      '  border-radius: 6px; cursor: pointer; color: hsl(var(--muted-foreground)); border: 1px solid transparent; }',
      '.lt-tab:hover { background: hsl(var(--accent)); color: hsl(var(--foreground)); }',
      '.lt-tab.active { background: hsl(var(--card)); color: hsl(var(--foreground)); border-color: hsl(var(--border));',
      '  box-shadow: 0 1px 2px rgb(0 0 0 / .08); }',
      '.lt-tab.pending { padding-right: 10px; }',
      '.lt-list { position: relative; } .lt-tab { user-select: none; -webkit-user-select: none; }',
      '.lt-tab.dragging { position: relative; z-index: 2; background: hsl(var(--card)); color: hsl(var(--foreground)); border-color: hsl(var(--border)); box-shadow: 0 3px 10px rgb(0 0 0 / .18); }',
      'html.local-tab-dragging, html.local-tab-dragging * { cursor: grabbing !important; }',
      '.lt-proj { font-weight: 600; flex: none; max-width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.lt-count { flex: none; min-width: 18px; padding: 0 5px; border-radius: 999px; text-align: center; font-size: 11px; line-height: 17px;',
      '  font-variant-numeric: tabular-nums; background: hsl(var(--muted)); color: hsl(var(--muted-foreground)); }',
      '.lt-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      // 灰：空闲；绿：Claude 正在运行；蓝：有没看过的新消息；橙（外面一圈）：等你选择（见 dotState）
      '.lt-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: hsl(var(--muted-foreground) / .45); }',
      '.lt-dot.on { background: #16a34a; box-shadow: 0 0 0 2px rgb(22 163 74 / .2); }',
      '.lt-dot.unread { background: #2563eb; box-shadow: 0 0 0 2px rgb(37 99 235 / .22); }',
      '.dark .lt-dot.unread { background: #3b82f6; box-shadow: 0 0 0 2px rgb(59 130 246 / .3); }',
      // 等你选择：除了颜色，外面再加一圈，色弱也分得出来
      '.lt-dot.waiting { background: #ea580c; box-shadow: 0 0 0 2px hsl(var(--background)), 0 0 0 3.5px #ea580c; }',
      '.lt-dot.none { background: transparent; }',
      '.lt-dot.pending { background: hsl(var(--muted-foreground)); animation: lt-pulse 1s ease-in-out infinite; }',
      '@keyframes lt-pulse { 50% { opacity: .3; } }',
      '@media (prefers-reduced-motion: reduce) { .lt-dot.pending { animation: none; } }',
      '.lt-close { flex: none; display: inline-flex; align-items: center; justify-content: center; min-width: 22px; height: 22px;',
      '  border-radius: 4px; padding: 0; border: 0; background: none; color: inherit; cursor: pointer; opacity: .55; }',
      '.lt-close .l-icon { width: 13px; height: 13px; }',
      '.lt-close:hover { opacity: 1; background: hsl(var(--muted)); }',
      '.lt-close.confirm { opacity: 1; padding: 0 6px; font-size: 12px; background: hsl(var(--destructive));',
      '  color: hsl(var(--destructive-foreground)); }',
      '@media (max-width: 640px) { .lt-home-label { display: none; } .lt-tab { max-width: 180px; } .lt-proj { max-width: 70px; } }',

      // ----- 侧边栏：会话 -----
      '.ls-switch { display: flex; gap: 2px; margin: 0 8px 8px; padding: 2px; border-radius: 8px; background: hsl(var(--muted)); }',
      '.ls-switch button { flex: 1; height: 26px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; border: 0;',
      '  border-radius: 6px; background: none; color: hsl(var(--muted-foreground)); font: 500 13px/1 system-ui, -apple-system, sans-serif; cursor: pointer; }',
      '.ls-switch button:hover { color: hsl(var(--foreground)); }',
      '.ls-switch button.active { background: hsl(var(--background)); color: hsl(var(--foreground)); box-shadow: 0 1px 2px rgb(0 0 0 / .1); }',
      '.ls-switch button:focus-visible, .ls-item:focus-visible { outline: 2px solid hsl(var(--ring)); outline-offset: 1px; }',
      '.ls-total { font-size: 11px; opacity: .7; font-variant-numeric: tabular-nums; }',
      '.ls-total:empty, .ls-alert[hidden], .ls-bar[hidden] { display: none; }',
      '.ls-bar { display: flex; align-items: center; gap: 8px; margin: 0 8px 6px; padding: 4px 4px 4px 10px; border-radius: 7px;',
      '  font-size: 12px; color: hsl(var(--muted-foreground)); background: rgb(37 99 235 / .08); }',
      '.ls-bar-text { flex: 1; min-width: 0; }',
      '.ls-read-all { flex: none; height: 24px; padding: 0 8px; border: 0; border-radius: 5px; background: none; cursor: pointer;',
      '  font: 500 12px/1 system-ui, -apple-system, sans-serif; color: #2563eb; }',
      '.dark .ls-read-all { color: #60a5fa; }',
      '.ls-read-all:hover { background: rgb(37 99 235 / .12); }',
      '.ls-read-all:focus-visible { outline: 2px solid hsl(var(--ring)); }',
      '#local-files-rail { gap: 4px; }',
      '#local-files-rail .ls-alert { position: absolute; left: 28px; top: 42px; pointer-events: none; }',
      '.ls-list { flex: 1; min-height: 0; overflow-y: auto; padding: 0 8px 8px; }',
      '.ls-item { padding: 7px 6px 8px 10px; margin-bottom: 2px; border-radius: 7px; cursor: pointer; }',
      '.ls-item:hover { background: hsl(var(--accent)); }',
      '.ls-item.active { background: hsl(var(--primary) / .12); }',
      '.ls-top { display: flex; align-items: center; gap: 8px; min-height: 22px; }',
      '.ls-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.ls-item.active .ls-title { font-weight: 600; }',
      '.ls-branch { width: 13px; height: 13px; margin-right: -3px; color: hsl(var(--muted-foreground)); }',
      '.ls-sub { padding-left: 15px; font-size: 12px; color: hsl(var(--muted-foreground)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.ls-item .lt-close { visibility: hidden; }',
      '.ls-item:hover .lt-close, .ls-item:focus-within .lt-close, .ls-item .lt-close.confirm { visibility: visible; }',
      '@media (hover: none) { .ls-item .lt-close { visibility: visible; } }',
      '.ls-foot { display: flex; gap: 6px; padding: 8px; border-top: 1px solid hsl(var(--border)); }',
      '.ls-foot .ls-new { flex: 1; width: auto; } .ls-foot .ls-old { flex: none; } .ls-foot .ls-search { flex: none; }',
      '#local-tabs .lt-search { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; border: 0; border-radius: 8px; background: transparent; color: hsl(var(--muted-foreground)); cursor: pointer; }',
      '#local-tabs .lt-search:hover { background: hsl(var(--accent)); color: hsl(var(--foreground)); }',
      '.ls-item[draggable="true"]:active { cursor: grabbing; }',
      '.ls-history { display: none; flex: 1; min-height: 0; flex-direction: column; }',
      '#local-files.view-sessions.ls-history-open .ls-history { display: flex; }',
      '#local-files.view-sessions.ls-history-open :is(.ls-list, .ls-bar) { display: none; }',
      '#local-files.ls-history-open .ls-old { background: hsl(var(--accent)); color: hsl(var(--foreground)); }',
      '.ls-history-head { display: flex; align-items: center; gap: 4px; padding: 0 8px 6px 4px; }',
      '.ls-history-head .lf-search { flex: 1; min-width: 0; }',
      '.ls-history-back svg { transform: rotate(180deg); }',
      '.ls-history-list { flex: 1; min-height: 0; overflow-y: auto; padding: 0 8px 8px; }',
      '.ls-history-more { width: 100%; justify-content: center; margin-top: 6px; }',
      '.ls-new { width: 100%; justify-content: center; }',
      '#local-files.view-sessions :is(.lf-search-wrap, .lf-remote-form, .lf-tree, .lf-add-remote, .lf-refresh) { display: none; }',
      '#local-files.view-files :is(.ls-list, .ls-foot, .ls-bar) { display: none; }',

      // ----- 侧边栏：文件目录 -----
      '#local-files { position: fixed; top: var(--local-tabs-h); left: 0; bottom: 0; width: var(--local-files-w); z-index: 40;',
      '  display: none; flex-direction: column; background: hsl(var(--card)); border-right: 1px solid hsl(var(--border));',
      '  color: hsl(var(--foreground)); font: 13px/1.4 system-ui, -apple-system, sans-serif; }',
      'html.local-files-shown #local-files { display: flex; }',
      '#local-files-rail { position: fixed; top: var(--local-tabs-h); left: 0; bottom: 0; width: 40px; z-index: 40; display: none;',
      '  flex-direction: column; align-items: flex-start; padding: 8px 6px; box-sizing: border-box;',
      '  background: hsl(var(--card)); border-right: 1px solid hsl(var(--border)); }',
      'html.local-files-rail #local-files-rail { display: flex; }',
      '.lf-head { display: flex; align-items: center; gap: 2px; padding: 8px 6px 6px 6px; }',
      '.lf-head .lf-name { padding-left: 4px; }',
      '.lf-home { display: none; }',
      '@media (max-width: 767px) { .lf-head .lf-toggle { display: none; } .lf-home { flex: none; display: inline-flex; align-items: center; gap: 7px; height: 38px; padding: 0 12px; border: 0; border-radius: 10px;',
      '  background: hsl(var(--muted)); color: hsl(var(--foreground)); font: 500 14px/1 system-ui, sans-serif; } .lf-home .l-icon { width: 17px; height: 17px; } .lf-head .lf-name { padding-left: 8px; } }',
      '.lf-refresh.spinning svg { animation: lf-spin .8s linear infinite; }',
      '.lf-row.ignored .lf-label, .lf-row.ignored .lf-kind { opacity: .5; }',
      '.lf-section { padding: 10px 8px 4px; font-size: 11px; font-weight: 600; letter-spacing: .02em; color: hsl(var(--muted-foreground)); }',
      '.lf-remote-head .lf-kind { color: #8b5cf6 !important; }',
      '.lf-remote-head .lf-label b, .lf-local-head .lf-label b { font-weight: 600; }',
      '.lf-remove.confirm { visibility: visible; width: auto !important; padding: 0 6px; color: #dc2626 !important; font-size: 12px; }',
      '.lf-remote-form { margin: 0 8px 8px; padding: 10px; border: 1px solid hsl(var(--border)); border-radius: 8px; display: flex; flex-direction: column; gap: 6px; }',
      '.lf-remote-form[hidden] { display: none; }',
      '.lf-form-title { font-weight: 600; font-size: 13px; }',
      '.lf-input { width: 100%; height: 30px; padding: 0 8px; border-radius: 6px; font: inherit; font-size: 13px; color: inherit; background: hsl(var(--background)); border: 1px solid hsl(var(--border)); outline: none; }',
      '.lf-input:focus { border-color: hsl(var(--ring)); }',
      '.lf-form-error { margin: 0; color: #dc2626; font-size: 12px; white-space: pre-wrap; word-break: break-word; }',
      '.lf-form-hint { margin: 0; color: hsl(var(--muted-foreground)); font-size: 11px; }',
      '.lf-form-actions { display: flex; gap: 6px; }',
      '@keyframes lf-spin { to { transform: rotate(360deg); } }',
      '.lf-head .l-btn, #local-files-rail .l-btn { border: 0; background: none; color: hsl(var(--muted-foreground)); width: 28px; height: 28px; }',
      '.lf-head .l-btn:hover, #local-files-rail .l-btn:hover { background: hsl(var(--accent)); color: hsl(var(--foreground)); }',
      '.lf-name { flex: 1; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.lf-search-wrap { padding: 0 8px 6px; }',
      '.lf-search { width: 100%; height: 30px; padding: 0 10px; border-radius: 7px; font: inherit; color: inherit;',
      '  background: hsl(var(--background)); border: 1px solid hsl(var(--border)); outline: none; }',
      '.lf-search:focus { border-color: hsl(var(--ring)); }',
      '.lf-tree { flex: 1; overflow: auto; padding: 2px 4px 24px; }',
      '.lf-row { display: flex; align-items: center; gap: 4px; height: 26px; padding-right: 4px; border-radius: 5px; cursor: pointer;',
      '  white-space: nowrap; color: hsl(var(--foreground)); }',
      '.lf-row:hover { background: hsl(var(--accent)); }',
      '.lf-row.selected { background: hsl(var(--primary) / .12); }',
      // 从外面拖文件进来时高亮要放进去的文件夹（整个目录区域 = 项目根目录）
      '.lf-row.lf-drop { background: hsl(var(--primary) / .18); outline: 1px dashed hsl(var(--primary)); outline-offset: -1px; }',
      '.lf-tree.lf-drop { outline: 2px dashed hsl(var(--primary)); outline-offset: -4px; }',
      '.lf-caret { width: 14px; flex: none; display: inline-flex; color: hsl(var(--muted-foreground)); }',
      '.lf-caret .l-icon { width: 14px; height: 14px; }',
      '.lf-caret .l-icon.open { transform: rotate(90deg); }',
      '.lf-kind { width: 15px; height: 15px; color: hsl(var(--muted-foreground)); }',
      '.lf-row.dir .lf-kind { color: #3b82f6; }',
      '.lf-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }',
      '.lf-reveal { visibility: hidden; width: 24px !important; height: 22px !important; border: 0 !important; background: none !important;',
      '  color: hsl(var(--muted-foreground)) !important; }',
      '.lf-reveal .l-icon { width: 14px; height: 14px; }',
      '.lf-row:hover .lf-reveal, .lf-row:focus-within .lf-reveal { visibility: visible; }',
      '.lf-reveal:hover { color: hsl(var(--foreground)) !important; background: hsl(var(--muted)) !important; }',
      '.lf-empty { padding: 12px; margin: 0; color: hsl(var(--muted-foreground)); white-space: normal; }',
      '.lf-resize { position: absolute; top: 0; right: -3px; bottom: 0; width: 6px; cursor: col-resize; z-index: 1; }',
      '.lf-resize:hover { background: hsl(var(--primary) / .35); }',
      '#local-files-backdrop { display: none; }',
      '@keyframes lf-in { from { transform: translateX(-100%); } to { transform: none; } }',
      '@media (max-width: 767px) {',
      '  #local-files { width: min(85vw, 340px); z-index: 47; box-shadow: 0 0 24px rgb(0 0 0 / .25); }',
      '  html.local-files-shown #local-files { animation: lf-in .22s cubic-bezier(.2,.8,.2,1); }',
      '  .lf-resize { display: none; }',
      '  .lf-reveal { display: none !important; }',
      '  html.local-files-shown #local-files-backdrop { display: block; position: fixed; inset: var(--local-tabs-h) 0 0 0; z-index: 46;',
      '    background: rgb(0 0 0 / .35); }',
      '}',

      // ----- 主页 -----
      '#local-home { position: fixed; top: var(--local-tabs-h); left: 0; right: 0; bottom: 0; z-index: 44; overflow-y: auto;',
      '  background: hsl(var(--background)); color: hsl(var(--foreground)); font: 14px/1.45 system-ui, -apple-system, sans-serif; }',
      '.lh-inner { max-width: 1180px; margin: 0 auto; padding: 20px 16px 48px; }',
      '.lh-header { display: flex; align-items: center; gap: 10px; margin-bottom: 18px; flex-wrap: wrap; }',
      '.lh-header h1 { font-size: 20px; font-weight: 650; margin: 0 6px 0 0; }',
      '.lh-search { flex: 0 1 280px; min-width: 140px; height: 32px; margin: 0 0 6px auto; padding: 0 12px; border-radius: 8px; font: inherit; color: inherit;',
      '  background: hsl(var(--card)); border: 1px solid hsl(var(--border)); outline: none; }',
      '.lh-search:focus { border-color: hsl(var(--ring)); box-shadow: 0 0 0 3px hsl(var(--ring) / .15); }',
      '.lh-header-actions { display: flex; align-items: center; gap: 6px; }',
      '.lh-header-actions .l-btn { height: 36px; }',
      '.lh-header-actions .l-btn.icon-only { width: 36px; }',
      '.lh-h2 { font-size: 12px; font-weight: 600; letter-spacing: .04em; color: hsl(var(--muted-foreground));',
      '  margin: 0 0 8px; display: flex; align-items: center; gap: 8px; }',
      '.lh-count { font-weight: 500; padding: 0 7px; border-radius: 999px; background: hsl(var(--muted)); }',
      '.lh-shells { margin-bottom: 18px; }',
      '.lh-h2 .lh-save-tabs { margin-left: auto; letter-spacing: 0; }',
      '.lh-saved { margin-bottom: 18px; }',
      '.lh-saved:empty { display: none; }',
      '.lh-saved-new { margin-bottom: 8px; max-width: 560px; }',
      '.lh-saved-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 8px; }',
      '.lh-saved-card { display: flex; flex-direction: column; gap: 6px; padding: 10px 10px 10px 12px; border-radius: 9px; min-width: 0;',
      '  background: hsl(var(--card)); border: 1px solid hsl(var(--border)); }',
      '.lh-saved-head { display: flex; align-items: center; gap: 8px; min-width: 0; }',
      '.lh-saved-head .lh-rename { flex: 1; min-width: 0; }',
      '.lh-saved-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }',
      '.lh-saved-actions { display: flex; align-items: center; gap: 2px; flex-shrink: 0; }',
      '.lh-saved-actions .l-btn.icon-only:not(.confirm) { border: 0; background: none; color: hsl(var(--muted-foreground)); }',
      '.lh-saved-sessions { display: flex; flex-wrap: wrap; gap: 4px; }',
      '.lh-saved-session { font-size: 12px; line-height: 20px; padding: 0 8px; border-radius: 999px; max-width: 220px;',
      '  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; background: hsl(var(--muted)); color: hsl(var(--muted-foreground)); }',
      '.lh-saved-session.open { color: hsl(var(--foreground)); box-shadow: inset 0 0 0 1px hsl(var(--primary) / .45); }',
      '.lh-saved-more { font-size: 12px; line-height: 20px; color: hsl(var(--muted-foreground)); padding: 0 4px; }',
      '.lh-shells:empty { display: none; }',
      '.lh-chips { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 8px; }',
      '.lh-chip { display: flex; align-items: center; gap: 8px; padding: 8px 8px 8px 12px; border-radius: 9px; cursor: pointer; min-width: 0;',
      '  background: hsl(var(--card)); border: 1px solid hsl(var(--border)); }',
      '.lh-chip:hover { border-color: hsl(var(--ring) / .5); }',
      '.lh-chip-main { flex: 1; min-width: 0; }',
      '.lh-chip-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }',
      '.lh-chip .l-btn { border: 0; background: none; color: hsl(var(--muted-foreground)); }',
      '.lh-views-bar { display: flex; align-items: flex-end; gap: 12px; border-bottom: 1px solid hsl(var(--border)); margin-bottom: 14px; }',
      '.lh-views { display: flex; gap: 4px; }',
      '.lh-view { padding: 8px 12px; border: 0; background: none; font: 500 14px/1 system-ui, -apple-system, sans-serif; cursor: pointer;',
      '  color: hsl(var(--muted-foreground)); border-bottom: 2px solid transparent; margin-bottom: -1px; }',
      '.lh-view:hover { color: hsl(var(--foreground)); }',
      '.lh-view.active { color: hsl(var(--foreground)); border-bottom-color: hsl(var(--primary)); }',
      // 项目分类和卡片
      '.lh-filterbar { display: flex; align-items: center; gap: 8px; margin-bottom: 14px; }',
      '.lh-filters { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; gap: 6px; }',
      '.lh-fchip { display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 10px; border-radius: 999px; cursor: pointer;',
      '  font: 500 13px/1 system-ui, -apple-system, sans-serif; color: hsl(var(--muted-foreground)); background: none;',
      '  border: 1px solid hsl(var(--border)); max-width: 220px; }',
      '.lh-fchip:hover { color: hsl(var(--foreground)); background: hsl(var(--accent)); }',
      '.lh-fchip.active { color: hsl(var(--primary-foreground)); background: hsl(var(--primary)); border-color: transparent; }',
      '.lh-fchip .l-icon { width: 13px; height: 13px; }',
      '.lh-fchip-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.lh-fcount { font-size: 11px; opacity: .7; font-variant-numeric: tabular-nums; }',
      '.lh-fchip.drop { outline: 2px dashed hsl(var(--primary)); outline-offset: 1px; }',
      '.lh-manage-toggle { flex: none; align-self: flex-start; }',
      '.lh-manage { background: hsl(var(--card)); border: 1px solid hsl(var(--border)); border-radius: 12px; padding: 12px; margin-bottom: 18px; }',
      '.lh-mrows { display: flex; flex-direction: column; gap: 2px; margin-bottom: 10px; }',
      '.lh-mrow { display: flex; align-items: center; gap: 8px; min-height: 34px; padding: 2px 4px 2px 8px; border-radius: 7px; }',
      '.lh-mrow:hover { background: hsl(var(--accent)); }',
      '.lh-mrow .lh-rename { flex: 1; }',
      '.lh-mrow-name { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }',
      '.lh-mrow .l-btn { border: 0; background: none; color: hsl(var(--muted-foreground)); width: 28px; height: 28px; }',
      '.lh-mrow .l-btn:hover:not(:disabled) { color: hsl(var(--foreground)); background: hsl(var(--background)); }',
      '.lh-mrow .l-btn:disabled { opacity: .3; cursor: default; }',
      '.lh-manage-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }',
      '.lh-manage-actions .lh-rename { flex: 1; min-width: 220px; max-width: 420px; }',
      '.lh-auto { margin-top: 12px; padding-top: 12px; border-top: 1px solid hsl(var(--border)); }',
      '.lh-auto-title { font-size: 12px; color: hsl(var(--muted-foreground)); margin-bottom: 8px; }',
      '.lh-auto-rows { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }',
      '.lh-auto-row { display: flex; align-items: flex-start; gap: 10px; padding: 6px 8px; border-radius: 7px; cursor: pointer; }',
      '.lh-auto-row:hover { background: hsl(var(--accent)); }',
      '.lh-auto-row input { margin-top: 3px; }',
      '.lh-spacer { flex: 1; }',
      '.lh-sec { margin-bottom: 18px; border-radius: 12px; }',
      '.lh-sec.drop { outline: 2px dashed hsl(var(--primary)); outline-offset: 4px; }',
      '.lh-sec-head { display: flex; align-items: center; gap: 6px; padding: 4px 6px 4px 2px; margin: 0 0 8px -2px; border: 0; background: none;',
      '  cursor: pointer; font: 600 13px/1.2 system-ui, -apple-system, sans-serif; color: hsl(var(--foreground)); border-radius: 6px; max-width: 100%; }',
      '.lh-sec-head:hover { background: hsl(var(--accent)); }',
      '.lh-sec-head:focus-visible { outline: 2px solid hsl(var(--ring)); }',
      '.lh-sec-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.lh-sec-caret { width: 14px; height: 14px; color: hsl(var(--muted-foreground)); transform: rotate(90deg); }',
      '.lh-sec.collapsed .lh-sec-caret { transform: none; }',
      '.lh-sec.collapsed .lh-sec-head { margin-bottom: 0; }',
      '.lh-sec-empty { font-size: 12px; color: hsl(var(--muted-foreground)); padding: 14px; border: 1px dashed hsl(var(--border)); border-radius: 10px; }',
      '.lh-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 10px; }',
      '.lh-card { position: relative; display: flex; flex-direction: column; gap: 3px; min-width: 0; padding: 12px 12px 10px; border-radius: 10px;',
      '  cursor: pointer; background: hsl(var(--card)); border: 1px solid hsl(var(--border)); }',
      '.lh-card:hover { border-color: hsl(var(--ring) / .5); box-shadow: 0 1px 3px rgb(0 0 0 / .06); }',
      '.lh-card:focus-visible { outline: 2px solid hsl(var(--ring)); outline-offset: 1px; }',
      '.lh-card.active { border-color: hsl(var(--primary)); box-shadow: 0 0 0 1px hsl(var(--primary)); }',
      '.lh-card.dragging { opacity: .45; }',
      '.lh-card.menu-open { z-index: 3; }',
      '.lh-card-top { display: flex; align-items: center; gap: 8px; min-width: 0; }',
      '.lh-card-name { flex: 1; min-width: 0; display: flex; align-items: center; gap: 5px; font-weight: 600; font-size: 14px; }',
      '.lh-card-name span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.lh-card-name .l-icon { width: 13px; height: 13px; }',
      '.lh-card-run { flex: none; display: inline-flex; align-items: center; gap: 5px; font-size: 12px; font-variant-numeric: tabular-nums;',
      '  color: hsl(var(--muted-foreground)); }',
      '.lh-card-latest { margin-top: 4px; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.lh-card-latest.none { color: hsl(var(--muted-foreground)); }',
      '.lh-card-actions { display: flex; align-items: center; gap: 6px; margin-top: 8px; }',
      '.lh-card-actions .primary .l-icon svg { fill: currentColor; }',
      '.lh-card-actions .l-icon { width: 13px; height: 13px; }',
      '.lh-card-more { border: 0 !important; background: none !important; color: hsl(var(--muted-foreground)) !important; width: 28px !important; height: 26px; }',
      '.lh-card-more:hover { color: hsl(var(--foreground)) !important; background: hsl(var(--accent)) !important; }',
      '.lh-menu { position: absolute; right: 8px; top: calc(100% - 6px); z-index: 5; min-width: 200px; max-width: min(280px, calc(100vw - 32px));',
      '  max-height: 60vh; overflow-y: auto; padding: 4px; border-radius: 9px; background: hsl(var(--popover, var(--card)));',
      '  color: hsl(var(--popover-foreground, var(--foreground))); border: 1px solid hsl(var(--border)); box-shadow: 0 8px 24px rgb(0 0 0 / .16); cursor: default; }',
      '.lh-menu-label { font-size: 11px; font-weight: 600; color: hsl(var(--muted-foreground)); padding: 6px 8px 4px; }',
      '.lh-menu-item { display: flex !important; align-items: center; gap: 8px; width: 100%; height: 30px; padding: 0 8px; border: 0; border-radius: 6px;',
      '  background: none; color: inherit; font: 13px/1 system-ui, -apple-system, sans-serif; text-align: left; cursor: pointer; }',
      '.lh-menu-item:hover, .lh-menu-item:focus-visible { background: hsl(var(--accent)); outline: none; }',
      '.lh-menu-item > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.lh-menu-item .l-icon { width: 14px; height: 14px; color: hsl(var(--muted-foreground)); }',
      '.lh-menu-check { flex: none; width: 14px; text-align: center; color: hsl(var(--primary)); }',
      '.lh-menu-sep { height: 1px; margin: 4px 2px; background: hsl(var(--border)); }',
      '.lh-menu .lh-rename { padding: 2px 4px; }',
      '.lh-menu .lh-rename .l-btn { display: none; }',
      // 项目详情抽屉
      '.lh-drawer-slot:empty { display: none; }',
      '.lh-backdrop { position: fixed; inset: var(--local-tabs-h) 0 0 0; z-index: 1; background: rgb(0 0 0 / .18); }',
      '.lh-drawer { position: fixed; top: var(--local-tabs-h); right: 0; bottom: 0; z-index: 2; width: min(560px, 100vw); overflow-y: auto;',
      '  background: hsl(var(--background)); border-left: 1px solid hsl(var(--border)); box-shadow: -12px 0 32px rgb(0 0 0 / .12); outline: none; }',
      '.lh-drawer.enter { animation: lh-slide .18s ease-out; }',
      '@keyframes lh-slide { from { transform: translateX(24px); opacity: 0; } to { transform: none; opacity: 1; } }',
      '@media (prefers-reduced-motion: reduce) { .lh-drawer.enter { animation: none; } }',
      '.lh-drawer .lh-detail { border: 0; border-radius: 0; background: none; padding: 18px 18px 40px; }',
      '.lh-drawer-close { flex: none; border: 0 !important; background: none !important; color: hsl(var(--muted-foreground)) !important; }',
      '.lh-drawer-close:hover { color: hsl(var(--foreground)) !important; background: hsl(var(--accent)) !important; }',
      '.lh-quick { flex: 1; min-width: 220px; display: flex; align-items: flex-end; gap: 8px; padding: 1px 1px 1px 12px; border-radius: 9px;',
      '  background: hsl(var(--card)); border: 1px solid hsl(var(--border)); }',
      '.lh-quick:focus-within { border-color: hsl(var(--primary) / .6); box-shadow: 0 0 0 3px hsl(var(--primary) / .15); }',
      '.lh-quick-icon { align-self: center; color: hsl(var(--muted-foreground)); }',
      '.lh-quick-input { flex: 1; min-width: 0; min-height: 34px; max-height: 200px; resize: none; padding: 7px 0; border: 0; outline: none;',
      '  background: transparent; color: inherit; font: 15px/20px system-ui, -apple-system, sans-serif; }',
      '.lh-quick .l-btn { height: 34px; width: 34px; flex: none; }',
      '.lw-group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 12px 24px;',
      '  border-top: 1px solid hsl(var(--border)); font: 13px system-ui, -apple-system, sans-serif; color: hsl(var(--foreground)); }',
      '.lw-group-label { font-weight: 600; }',
      '.lw-group select, .lw-group input { height: 32px; padding: 0 8px; border-radius: 7px; font: inherit; color: hsl(var(--foreground));',
      '  background: hsl(var(--background)); border: 1px solid hsl(var(--border)); }',
      '.lw-group select { max-width: 220px; }',
      '.lw-group input { width: 160px; }',
      '.lw-group input[hidden] { display: none; }',
      '.lw-group-hint { margin-left: auto; font-size: 12px; color: hsl(var(--muted-foreground)); }',
      '.lh-group-pick { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: hsl(var(--muted-foreground)); }',
      '.lh-group-select { height: 30px; max-width: 180px; padding: 0 6px; border-radius: 7px; font: 13px system-ui, -apple-system, sans-serif;',
      '  color: hsl(var(--foreground)); background: hsl(var(--card)); border: 1px solid hsl(var(--border)); }',
      '.lh-sub { font-size: 12px; color: hsl(var(--muted-foreground)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.lh-detail { min-width: 0; background: hsl(var(--card)); border: 1px solid hsl(var(--border)); border-radius: 12px; padding: 16px; }',
      '.lh-detail-head { display: flex; align-items: flex-start; gap: 8px; margin-bottom: 12px; }',
      '.lh-detail-title { flex: 1; min-width: 0; }',
      '.lh-title { display: flex; align-items: center; gap: 6px; font-size: 18px; font-weight: 650; margin: 0 0 2px; }',
      '.lh-title span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.lh-path { font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: hsl(var(--muted-foreground));',
      '  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.lh-toolbar { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 18px; padding-bottom: 14px; border-bottom: 1px solid hsl(var(--border)); }',
      '.lh-toolbar .primary .l-icon svg { fill: currentColor; }',
      '.lh-rows { display: flex; flex-direction: column; gap: 4px; }',
      '.lh-row { display: flex; align-items: center; gap: 10px; padding: 8px 8px 8px 12px; border-radius: 8px; cursor: pointer;',
      '  border: 1px solid hsl(var(--border)); background: hsl(var(--background)); min-width: 0; min-height: 50px; }',
      '.lh-row:hover { border-color: hsl(var(--ring) / .5); }',
      '.lh-row.static { cursor: default; }',
      '.lh-row-main { flex: 1; min-width: 0; }',
      '.lh-row-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.lh-row-actions { display: flex; gap: 2px; flex: none; visibility: hidden; }',
      '.lh-row:hover .lh-row-actions, .lh-row:focus-within .lh-row-actions, .lh-row-actions.visible { visibility: visible; }',
      '.lh-row-actions .l-btn:not(.small) { border: 0; background: none; color: hsl(var(--muted-foreground)); }',
      '.lh-row-actions .l-btn:not(.small):hover { background: hsl(var(--accent)); color: hsl(var(--foreground)); }',
      '.lh-time { flex: none; font-size: 12px; color: hsl(var(--muted-foreground)); }',
      '.lh-more { margin-top: 10px; width: 100%; justify-content: center; }',
      '.lh-rename { display: flex; gap: 6px; align-items: center; }',
      '.lh-rename-input { flex: 1; min-width: 0; height: 30px; padding: 0 10px; border-radius: 7px; font: inherit; color: inherit;',
      '  background: hsl(var(--background)); border: 1px solid hsl(var(--ring)); outline: none; }',
      '.lh-archived .lh-h2 { margin-top: 6px; }',
      '.lh-archived .lh-rows { margin-bottom: 22px; }',
      '.lh-empty { color: hsl(var(--muted-foreground)); margin: 4px 0 16px; }',
      '@media (hover: none) { .lh-row-actions { visibility: visible; } }',
      '@media (max-width: 767px) {',
      '  .lh-header h1 { display: none; }',
      '  .lh-filterbar { align-items: flex-start; }',
      // 搜索框单独一行放在上面，视图标签（项目、最近项目、已归档）不再被挤成竖排
      '  .lh-views-bar { flex-wrap: wrap; gap: 0; }',
      '  .lh-search { order: -1; flex: 1 1 100%; height: 40px; margin: 0 0 6px; font-size: 16px; }',
      '  .lh-view { white-space: nowrap; padding: 10px 12px; font-size: 15px; }',
      '  .lh-inner { padding: 14px 12px calc(32px + env(safe-area-inset-bottom, 0px)); }',
      '  .lh-quick-input { font-size: 16px; }',
      '  .lh-filters { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; padding-bottom: 2px; }',
      '  .lh-filters::-webkit-scrollbar { display: none; }',
      '  .lh-fchip { flex: none; }',
      '  .lh-cards { grid-template-columns: 1fr; gap: 8px; }',
      '  .lh-card { padding: 10px 12px 8px; }',
      '  .lh-drawer { width: 100vw; border-left: 0; top: calc(var(--local-tabs-h) + 28px); border-radius: 18px 18px 0 0; }',
      '  .lh-drawer.enter { animation: lm-up .22s cubic-bezier(.2,.8,.2,1); }',
      '  @keyframes lm-up { from { transform: translateY(60%); opacity: .4; } to { transform: none; opacity: 1; } }',
      '  .lh-drawer .lh-detail { padding: 14px 16px 40px; }',
      '}',

      // ----- 手机主页 -----
      '#local-home.lm { display: flex; flex-direction: column; overflow: hidden; font-size: 15px; }',
      '.lm button { font: inherit; color: inherit; -webkit-tap-highlight-color: transparent; }',
      '.lm-scroll { flex: 1; min-height: 0; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; padding: 20px 16px 24px; }',
      '.lm-head { display: flex; align-items: flex-start; gap: 12px; margin: 0 4px 20px; }',
      '.lm-hello { flex: 1; min-width: 0; }',
      '.lm-hello h1 { margin: 0; font: 600 28px/1.25 Georgia, "Noto Serif", "Noto Serif CJK SC", "Songti SC", serif; }',
      '.lm-hello p { margin: 4px 0 0; color: hsl(var(--muted-foreground)); }',
      '.lm-hello p.waiting { color: hsl(var(--primary)); }',
      '.lm-round { flex: none; width: 42px; height: 42px; margin: -2px -6px 0 0; display: flex; align-items: center; justify-content: center; border: 0; border-radius: 50%; background: none; }',
      '.lm-round .l-icon { width: 21px; height: 21px; color: hsl(var(--muted-foreground)); }',
      '.lm-seg { display: flex; padding: 3px; border-radius: 13px; background: hsl(var(--muted)); margin-bottom: 22px; }',
      '.lm-seg button { flex: 1; height: 38px; border: 0; border-radius: 10px; background: none; color: hsl(var(--muted-foreground)); font-weight: 500; }',
      '.lm-seg button.active { background: hsl(var(--card)); color: hsl(var(--foreground)); box-shadow: 0 1px 3px rgb(0 0 0 / .12); }',
      '.lm-sec { margin-bottom: 24px; }',
      '.lm-sec-head { display: flex; align-items: center; gap: 7px; margin: 0 6px 8px; color: hsl(var(--muted-foreground)); }',
      '.lm-sec-head h2 { margin: 0; font-size: 13px; font-weight: 600; } .lm-count { font-size: 13px; opacity: .75; }',
      '.lm-list { border: 1px solid hsl(var(--border)); border-radius: 16px; background: hsl(var(--card)); overflow: hidden; }',
      '.lm-row { display: flex; align-items: center; min-height: 62px; }',
      '.lm-row + .lm-row { border-top: 1px solid hsl(var(--border)); }',
      '.lm-row:has(.lm-go:active) { background: hsl(var(--accent)); }',
      '.lm-go { flex: 1; min-width: 0; align-self: stretch; display: flex; align-items: center; gap: 13px; padding: 10px 14px; border: 0; background: none; text-align: left; }',
      '.lm-go .lt-dot { width: 9px; height: 9px; }',
      '.lm-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; line-height: 1.35; }',
      '.lm-title, .lm-sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.lm-title { font-size: 16px; font-weight: 500; }',
      '.lm-sub { font-size: 13px; color: hsl(var(--muted-foreground)); }',
      '.lm-row.waiting .lm-sub { color: hsl(var(--primary)); }',
      '.lm .lm-x { flex: none; min-width: 44px; height: 44px; margin-right: 4px; justify-content: center; border: 0; }',
      '.lm .lm-x:not(.confirm) { background: none; color: hsl(var(--muted-foreground)); }',
      '.lm-folder { position: relative; flex: none; width: 36px; height: 36px; display: flex; align-items: center; justify-content: center; border-radius: 10px; background: hsl(var(--muted)); color: hsl(var(--muted-foreground)); }',
      '.lm-folder .l-icon { width: 18px; height: 18px; }',
      '.lm-folder .lt-dot { position: absolute; top: -2px; right: -2px; }',
      '.lm-note { margin: 0; padding: 18px 16px; color: hsl(var(--muted-foreground)); }',
      '.lm-more { width: 100%; height: 48px; border: 0; border-top: 1px solid hsl(var(--border)); background: none; }',
      '.lm .lm-more { color: hsl(var(--muted-foreground)); }',
      '.lm-back { display: flex; align-items: center; gap: 6px; min-height: 44px; margin-bottom: 8px; padding: 0 10px 0 0; border: 0; background: none; }',
      '.lm .lm-back { font-weight: 600; font-size: 17px; }',
      '.lm-done { margin-bottom: 16px; }',
      '.lm .lh-fchip { height: 36px; padding: 0 14px; font-size: 14px; }',
      '.lm .lh-filterbar { margin: 0 -16px 14px; } .lm .lh-filters { padding: 0 16px; }',
      '.lm .lh-saved { margin-bottom: 24px; } .lm .lh-saved-list { grid-template-columns: minmax(0, 1fr); } .lm .lh-saved .lh-h2 { margin-left: 6px; font-size: 13px; letter-spacing: 0; }',
      '.lm .lh-saved-card { border-radius: 16px; padding: 12px 12px 12px 14px; }',
      // 底部输入框
      '.lm-dock { flex: none; padding: 8px 12px calc(12px + env(safe-area-inset-bottom, 0px)); }',
      '.lm-dock .lh-quick { min-width: 0; flex-wrap: wrap; gap: 4px 8px; padding: 10px 10px 10px 16px; border-radius: 22px; background: hsl(var(--card)); border: 1px solid hsl(var(--border)); box-shadow: 0 2px 14px rgb(0 0 0 / .07); }',
      '.lm-dock .lh-quick:focus-within { box-shadow: 0 2px 14px rgb(0 0 0 / .07); }',
      '.lm-dock .lh-quick-icon { display: none; }',
      '.lm-dock .lh-quick-input { flex: 1 1 100%; max-height: 140px; }',
      '.lm-where { display: inline-flex; align-items: center; gap: 6px; max-width: calc(100% - 56px); height: 36px; margin: 0 auto 0 -8px; padding: 0 10px; border: 0; border-radius: 18px; background: none; overflow: hidden; }',
      '.lm .lm-where { color: hsl(var(--muted-foreground)); font-size: 14px; }',
      '.lm-where > span:not(.l-icon) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.lm-where .l-icon { width: 15px; height: 15px; flex: none; } .lm-where-arrow { transform: rotate(90deg); }',
      '.lm-dock .lh-quick .l-btn { width: 40px; height: 40px; border-radius: 50%; }',
      '#local-proposals { position: fixed; top: calc(var(--local-tabs-h) + 114px); right: 16px; z-index: 48; width: min(360px, calc(100vw - 32px));',
      '  max-height: calc(100vh - var(--local-tabs-h) - 140px); overflow-y: auto; display: flex; flex-direction: column; gap: 10px;',
      '  font: 13px/1.5 system-ui, -apple-system, sans-serif; }',
      '.lp-card { flex: none; padding: 12px; border-radius: 10px; background: hsl(var(--popover, var(--card))); color: hsl(var(--foreground));',
      '  border: 1px solid hsl(var(--border)); box-shadow: 0 8px 24px rgb(0 0 0 / .2); }',
      '.lp-from { font-size: 12px; color: hsl(var(--muted-foreground)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.lp-title { margin: 2px 0 6px; font-weight: 600; font-size: 14px; overflow-wrap: anywhere; }',
      '.lp-prompt { max-height: 150px; overflow-y: auto; padding: 8px; border-radius: 7px; background: hsl(var(--muted) / .6); font-size: 12px;',
      '  white-space: pre-wrap; overflow-wrap: anywhere; }',
      '.lp-prompt:focus-visible { outline: 2px solid hsl(var(--ring)); }',
      '.lp-actions { display: flex; gap: 6px; margin-top: 10px; }',

      '#local-toast { position: fixed; left: 50%; bottom: 24px; transform: translate(-50%, 20px); z-index: 60; opacity: 0;',
      '  pointer-events: none; transition: opacity .2s, transform .2s; padding: 8px 14px; border-radius: 8px;',
      '  background: #18181b; color: #fafafa; font: 13px/1.4 system-ui, sans-serif; max-width: calc(100vw - 32px); }',
      '#local-toast.show { opacity: 1; transform: translate(-50%, 0); }',
    ].join('\n');
    document.head.appendChild(style);
  }

  // 给 path-links.js 用
  L.ui = { SESSION_TYPE: SESSION_TYPE, sessionRefText: sessionRefText, pickSession: pickSession, goToSession: goToSession,
    currentTab: function () { var key = home.open ? null : pageTabKey(); return key ? allTabs().find(function (tab) { return tab.key === key; }) || null : null; },
    openTabs: function () { return allTabs(); }, openSheet: openSheet, openActions: openActions, moreButton: moreButton, noHover: noHover, isMobile: isMobile, openHistory: openHistory, IS_LOCAL: IS_LOCAL, send: send, toast: toast, errorText: errorText, el: el, icon: icon, menuItem: menuItem, currentProject: currentProject,
    api: api, authToken: authToken, openFileInEditor: openFileInEditor, whenReady: whenReady,
    // 给阅读视图（reader.js）
    pageTabKey: pageTabKey, workspaceTab: workspaceTab, homeOpen: function () { return home.open; }, filesProject: filesProject,
    uploadMenu: toggleUploadMenu, uploadFiles: sendFiles, uploading: function () { return sending.busy ? sending.text || '…' : ''; }, syncUploadButton: syncUploadButton };

  // ================= 启动 =================

  function start() {
    installStyle();
    interceptMenuButton();
    installShellExit();
    installTerminalDrop();
    installFilesPaste();
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape' || !home.open || home.renaming) { return; }
      // 一层一层关：先关菜单，再关抽屉，最后才离开主页
      if (home.menu) { closeMenu(); return; }
      if (home.selectedId && home.view !== 'archived') { closeDrawer(); return; }
      leaveHome();
    });
    // 点菜单外面就关掉菜单。在按下时关、不重画，免得点击落到被换掉的元素上。
    document.addEventListener('pointerdown', function (event) {
      if (home.menu && !(event.target.closest && event.target.closest('.lh-menu, .lh-card-more'))) { closeMenu(); }
    }, true);
    document.addEventListener('dragend', function () { endDrag(); }, true);
    document.addEventListener('pointerdown', function (event) {
      if (!(event.target.closest && event.target.closest('#local-upload-menu, .lt-upload, .lr-attach'))) { closeUploadMenu(); }
    }, true);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { refreshTabs(); }
    });
    window.addEventListener('focus', function () {
      if (filesVisible()) { loadFiles(); }
      if (home.open) { loadHome(); }
    });
    // 浏览器前进后退时马上更新标签的选中状态。
    // 浏览器后退前进：回到主页的地址就打开主页，离开 / 就关掉主页（让 Shell 连上那个对话）。
    window.addEventListener('popstate', function () {
      if (tabs.loggedIn) {
        var state = window.history.state;
        if (state && state.usr && state.usr.localHome && window.location.pathname === '/') {
          openHome();
        } else if (home.open && window.location.pathname !== '/') {
          closeHome();
        }
      }
      setTimeout(renderTabs, 0);
    });
    mobileQuery.addEventListener('change', function () { files.drawerOpen = false; if (home.open) { document.getElementById('local-home').remove(); buildHome(); } syncFiles(); renderTabs(); });

    var showHomeFirst = L.startedAtHome !== undefined ? L.startedAtHome : window.location.pathname === '/';
    api('/__local/tabs').then(function (result) {
      tabs.loggedIn = result.ok && Boolean(result.body) && Array.isArray(result.body.tabs);
      if (tabs.loggedIn) { tabs.server = result.body.tabs; handleForks(result.body.forks); }
      renderTabs();
      syncFiles();
      if (showHomeFirst && tabs.loggedIn) {
        openHome(); // 主程序可能已经自己跳到了上次的会话，openHome 会把地址换回 /
      } else {
        L.setHomeMode(false); // 没有主页（未登录等）时不能一直拦着 Shell
      }
      if (L.bootReady) { L.bootReady('workspace'); }
    });

    setInterval(refreshTabs, 3000);
    window.addEventListener('local-shell-closed', function () { refreshTabs(); });
    // 页面切到后台：正看着的标签记为看过，之后的新消息才显示蓝点；回到前台马上刷新状态。
    document.addEventListener('visibilitychange', function () {
      if (!tabs.loggedIn) { return; }
      if (document.hidden) {
        if (!home.open) { markSeen(pageTabKey()); }
      } else {
        refreshTabs();
        if (filesVisible()) { loadFiles(); }
      }
    });
    window.addEventListener('focus', function () {
      if (tabs.loggedIn && filesVisible()) { loadFiles(); }
    });
    setInterval(function () {
      if (!tabs.loggedIn) { return; }
      enforceWorkspaceTabs();
      ensureCurrentTab();
      settlePending();
      followNewSession();
      renderTabs();
      syncTerminalButton();
      syncFiles();
    }, 500);
    // 文件目录：看着的时候定时重新读（没变化不会重画）。这个项目里有 Claude 正在运行（多半在改文件）时每 4 秒，
    // 否则每 15 秒。Claude 一停下（状态变化）也会马上读一次，见 acceptServerTabs。
    setInterval(function () {
      if (!filesVisible() || document.hidden) { return; }
      var working = tabs.server.some(function (tab) { return tab.projectId === files.projectId && tab.status === 'busy'; });
      if (Date.now() - (files.lastLoadAt || 0) >= (working ? 4000 : 15000)) { loadFiles(); }
      // 远程目录每 30 秒读一次看得见的文件夹（ssh 连接复用，很快）
      if (remote.list.length && Date.now() - (remote.lastRefresh || 0) >= 30000) {
        remote.lastRefresh = Date.now();
        refreshRemoteDirs();
      }
    }, 2000);
    // 主页开着时，新建项目等由主程序完成的改动也要显示出来。
    setInterval(function () {
      if (home.open && !document.hidden && !home.renaming) { loadProjects(); }
    }, 15000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
