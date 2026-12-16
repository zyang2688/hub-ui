// 由 launcher.mjs 的网关注入。这个脚本在主程序之前同步执行。
(function () {
  'use strict';

  // 工作区只用 Shell，标签页按钮都藏起来了（见 workspace-ui.js）。Source Control 用户说基本用不到，也一起去掉。
  // 主程序启动时从 localStorage 读取 activeTab，所以要抢在它之前写入；?tab=shell 跳转链接也走这里。
  var ALLOWED_TABS = ['shell'];
  var url = new URL(window.location.href);
  try {
    if (ALLOWED_TABS.indexOf(localStorage.getItem('activeTab')) === -1 || url.searchParams.get('tab') === 'shell') {
      localStorage.setItem('activeTab', 'shell');
    }
  } catch (e) { /* 无痕模式下由 workspace-ui.js 启动后再切 */ }
  var jumpLink = url.searchParams.has('tab');
  if (jumpLink) {
    url.searchParams.delete('tab');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  }

  // 从外面打开网站（输入地址、书签、主屏幕图标）一律从主页开始。刷新、前进后退、页面里点开的链接、
  // 带 ?tab= 的跳转链接（会话通知等）还是去原来的地址。要抢在主程序读地址之前改。
  try {
    var navigation = performance.getEntriesByType('navigation')[0];
    var fromOutside = !document.referrer || new URL(document.referrer).origin !== location.origin;
    if (navigation && navigation.type === 'navigate' && fromOutside && !jumpLink && /^\/session\//.test(location.pathname)) {
      history.replaceState(null, '', '/');
    }
  } catch (e) { /* 老浏览器：照原来的地址打开 */ }
  var startedAtHome = location.pathname === '/'; // 主程序启动后会自己跳到上次的会话，workspace-ui.js 要看的是一开始的地址

  // 启动遮罩：主程序先画出来的是原版界面，等标签栏、主页、阅读视图都就位了再露出来，免得每次刷新先闪一下旧界面。
  // 各部分用 bootWait / bootReady 登记；最多遮 4 秒。主页、标签栏、阅读视图都挂在 body 上，只遮主程序的 #root。
  var bootWaits = { workspace: true };
  document.documentElement.classList.add('local-booting');
  var bootStyle = document.createElement('style');
  bootStyle.textContent = 'html.local-booting #root { visibility: hidden !important; }';
  (document.head || document.documentElement).appendChild(bootStyle);
  function bootDone() {
    bootWaits = {};
    document.documentElement.classList.remove('local-booting');
  }
  function bootWait(name) {
    if (document.documentElement.classList.contains('local-booting')) { bootWaits[name] = true; }
  }
  function bootReady(name) {
    delete bootWaits[name];
    if (!Object.keys(bootWaits).length) { bootDone(); }
  }
  setTimeout(bootDone, 4000);

  function currentSessionId() {
    var match = window.location.pathname.match(/^\/session\/([^/]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  }

  function activeTab() {
    try { return localStorage.getItem('activeTab') || 'chat'; } catch (e) { return 'chat'; }
  }

  // 选中的项目、切换项目的回调等只存在 React 状态里，所以从 React 当前的组件树里找。
  // 从 FiberRoot.current 往下找，拿到的一定是最新一次渲染的值。
  // 深度优先走一遍组件树，visit 返回 true 就停下。先序遍历：父组件总在它的子孙之前。
  function walkReact(visit) {
    var container = document.getElementById('root');
    if (!container) { return; }
    var key = Object.keys(container).find(function (k) { return k.indexOf('__reactContainer$') === 0; });
    var fiberRoot = key && container[key] && container[key].stateNode;
    var stack = fiberRoot && fiberRoot.current ? [fiberRoot.current] : [];
    var visited = 0;
    while (stack.length && visited < 50000) {
      var fiber = stack.pop();
      visited += 1;
      if (visit(fiber)) { return; }
      if (fiber.sibling) { stack.push(fiber.sibling); }
      if (fiber.child) { stack.push(fiber.child); }
    }
  }

  // test 返回非空值就停下并返回它。
  function findInReact(test) {
    var found = null;
    walkReact(function (fiber) {
      var props = fiber.memoizedProps;
      found = props && typeof props === 'object' ? test(props) : null;
      return Boolean(found);
    });
    return found;
  }

  // 新对话页面的地址是 /，选中的项目只能从 React 状态里拿。
  function selectedProject() {
    return findInReact(function (props) {
      var project = props.selectedProject;
      return project && typeof project.projectId === 'string' ? project : null;
    });
  }

  // 切换工作区标签页（shell / git），用工作区自己的 setActiveTab。没有选中项目时找不到，返回 false。
  function setAppTab(tab) {
    var setter = findInReact(function (props) {
      return typeof props.setActiveTab === 'function' && 'activeTab' in props ? props.setActiveTab : null;
    });
    if (!setter) { return false; }
    setter(tab);
    return true;
  }

  function installStyle() {
    var style = document.createElement('style');
    style.textContent = [
      // 滑动都由脚本处理，否则手机浏览器接管手势后会中断触摸事件。
      '.xterm { touch-action: none; -webkit-touch-callout: none; }',
      // 没有 WebGL 时 xterm 用普通网页文字画，靠“同一个字连写 32 遍”量字宽。Chrome 会把连着的全角标点挤成半宽，
      // 量出来偏小，xterm 就给每个标点多补间距，整行往右推，最右边的字被切掉。关掉标点挤压。
      '.xterm, .xterm * { text-spacing-trim: space-all !important; text-autospace: no-autospace !important; }',
      // 右侧的“快速设置”按钮和面板：里面是聊天页的选项（聊天页已经隐藏）和深浅色（主页的设置里也有），
      // 按钮还会盖住终端最右边几个字，所以去掉。以前把面板固定在右边的，也一起藏起来。
      'button.fixed.z-50.rounded-l-md.touch-none { display: none !important; }',
      'div.relative.h-full.w-64.flex-shrink-0.border-l:has([id^="quick-settings"]) { display: none !important; }',
    ].join('\n');
    document.head.appendChild(style);
  }

  // 手机滑动 Shell 标签页。xterm 的触摸滚动只会移动自己的滚动条；Claude Code 全屏界面
  // 没有滚动条，历史由它自己管理，只认滚轮。所以没有可滚动内容时，把滑动转成滚轮事件。
  // ---------- 手机输入法选字后把前面的字又输入一遍 ----------
  // xterm 用一个隐藏的输入框接收输入，打过的字一直留在里面，从不清空。它靠比较输入框前后的内容
  // 算出新输入的字；手机输入法上屏时常会改写框里已有的文字（重新分词、整段替换），比较对不上，
  // xterm 就把整个输入框的内容当成新输入发出去，前面打过的字又出现一遍。
  // 改成：停止输入一小会儿、而且没有正在拼的字时清空这个输入框，输入法就没有旧文字可改写。
  // 等 400ms 是为了让 xterm 先把这次的输入发完（它用 setTimeout 0 读输入框）。
  function installImeReset() {
    var IDLE_MS = 400;
    var composing = false;
    var timer = null;

    function helper(target) {
      return target && target.classList && target.classList.contains('xterm-helper-textarea') ? target : null;
    }

    function onEvent(event) {
      var textarea = helper(event.target);
      if (!textarea) { return; }
      if (event.type === 'compositionstart') { composing = true; }
      if (event.type === 'compositionend') { composing = false; }
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (!composing && textarea.value && document.activeElement === textarea) {
          textarea.value = '';
        }
      }, IDLE_MS);
    }

    ['keydown', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend'].forEach(function (type) {
      document.addEventListener(type, onEvent, true);
    });
    // 离开输入框时也清空（切标签、收起键盘），回来时从空的开始。
    document.addEventListener('focusout', function (event) {
      var textarea = helper(event.target);
      if (!textarea) { return; }
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (document.activeElement !== textarea) {
          composing = false;
          textarea.value = '';
        }
      }, IDLE_MS);
    }, true);
  }

  function installTouchScroll() {
    var PIXELS_PER_LINE = 20;
    var START_THRESHOLD = 8;
    var HOLD_MS = 550; // 按住不动会进入选择文字，这种手势不能当滚动
    var gesture = null;
    var inertiaFrame = null;

    function hasOwnScrollback(terminal) {
      var viewport = terminal.querySelector('.xterm-viewport');
      return Boolean(viewport) && viewport.scrollHeight > viewport.clientHeight + 1;
    }

    function sendLines(terminal, lines, x, y) {
      for (var i = 0; i < Math.abs(lines); i += 1) {
        terminal.dispatchEvent(new WheelEvent('wheel', {
          deltaY: lines > 0 ? 1 : -1,
          deltaMode: 1, // 按行计算，每次正好对应一格滚轮
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
        }));
      }
    }

    function stopInertia() {
      if (inertiaFrame !== null) {
        cancelAnimationFrame(inertiaFrame);
        inertiaFrame = null;
      }
    }

    function startInertia(state) {
      var velocity = Math.max(-3, Math.min(3, state.velocity));
      var pending = 0;
      var last = performance.now();
      function step(now) {
        var elapsed = Math.max(1, now - last);
        last = now;
        velocity *= Math.pow(0.95, elapsed / 16);
        if (Math.abs(velocity) < 0.05 || !state.terminal.isConnected) {
          inertiaFrame = null;
          return;
        }
        pending += velocity * elapsed;
        var lines = Math.trunc(pending / PIXELS_PER_LINE);
        pending -= lines * PIXELS_PER_LINE;
        sendLines(state.terminal, lines, state.x, state.y);
        inertiaFrame = requestAnimationFrame(step);
      }
      inertiaFrame = requestAnimationFrame(step);
    }

    document.addEventListener('touchstart', function (event) {
      stopInertia();
      gesture = null;
      var terminal = event.target.closest && event.target.closest('.xterm');
      if (!terminal || event.touches.length !== 1 || hasOwnScrollback(terminal)) {
        return;
      }
      var touch = event.touches[0];
      gesture = {
        terminal: terminal, startY: touch.clientY, lastY: touch.clientY, x: touch.clientX, y: touch.clientY,
        startedAt: performance.now(), lastAt: performance.now(), scrolling: false, pending: 0, velocity: 0,
      };
    }, { capture: true, passive: true });

    // 要拦下浏览器自己的滚动，只能用非 passive 的监听。挂在整个页面上的话，页面上任何地方滑动（比如阅读视图）
    // 浏览器都得先等脚本空闲，脚本一忙就卡一下，所以只挂在终端上（见 __cloudcliTerminalOpened）。
    terminalTouchMove = function (event) {
      if (!gesture) {
        return;
      }
      if (event.touches.length !== 1) {
        gesture = null; // 双指是缩放
        return;
      }
      var touch = event.touches[0];
      var now = performance.now();
      if (!gesture.scrolling) {
        if (Math.abs(touch.clientY - gesture.startY) < START_THRESHOLD) {
          return;
        }
        if (now - gesture.startedAt > HOLD_MS) {
          gesture = null;
          return;
        }
        gesture.scrolling = true;
      }
      event.preventDefault();
      var delta = gesture.lastY - touch.clientY; // 手指上滑，内容往后翻
      var elapsed = Math.max(1, now - gesture.lastAt);
      gesture.velocity = gesture.velocity * 0.4 + (delta / elapsed) * 0.6;
      gesture.lastY = touch.clientY;
      gesture.lastAt = now;
      gesture.pending += delta;
      var lines = Math.trunc(gesture.pending / PIXELS_PER_LINE);
      gesture.pending -= lines * PIXELS_PER_LINE;
      sendLines(gesture.terminal, lines, gesture.x, gesture.y);
    };

    document.addEventListener('touchend', function () {
      var finished = gesture;
      gesture = null;
      // 手指停住后才松开，就不再惯性滑动
      if (finished && finished.scrolling && performance.now() - finished.lastAt < 90) {
        startInertia(finished);
      }
    }, { capture: true, passive: true });

    document.addEventListener('touchcancel', function () {
      gesture = null;
    }, { capture: true, passive: true });
  }

  // 在 Shell 标签页里执行 /clear（或 /resume）后，终端里的 Claude 换到了另一个会话，
  // 页面却还停在旧会话上。服务端发现后告诉这里，跳到 Claude 实际所在的会话。
  var followBusy = false;
  // 跟到新会话时（/clear 之后、新对话有了 ID），终端还是同一个，告诉主程序这次别断开 Shell（见 shell-terminal.mjs 的 patchKeepShell）。
  var keepShell = null;
  function keepShellFor(from, to) {
    keepShell = { from: from || null, to: String(to), until: Date.now() + 30000 }; // 主程序要等会话列表里有了新会话才真正选中它
  }
  window.__cloudcliKeepShell = function (from, to) {
    var keep = keepShell;
    if (!keep || Date.now() > keep.until || keep.from !== (from || null) || keep.to !== String(to)) { return false; }
    keepShell = null;
    // 没重连，服务端不知道网页已经跟过来了：告诉它（见 shell-follow.mjs 的 adoptSession）
    var token = '';
    try { token = localStorage.getItem('auth-token') || ''; } catch (e) { /* 没有就算了 */ }
    fetch('/__local/shell-follow?session=' + encodeURIComponent(keep.to) + '&adopt=1', {
      headers: { authorization: 'Bearer ' + token }, cache: 'no-store',
    }).catch(function () { /* 下次重连时也会记上 */ });
    return true;
  };

  // 平时每 3 秒问一次；按了回车（可能是 /clear、/resume）后很快再问几次，不用干等。
  var followSoonTimers = [];
  function followSoon() {
    followSoonTimers.forEach(clearTimeout);
    followSoonTimers = [400, 1200, 2500].map(function (ms) { return setTimeout(followShell, ms); });
  }

  function followShell() {
    var sessionId = currentSessionId();
    if (followBusy || !sessionId || activeTab() !== 'shell' || document.hidden) {
      return;
    }
    var token = '';
    try { token = localStorage.getItem('auth-token') || ''; } catch (e) { return; }
    followBusy = true;
    fetch('/__local/shell-follow?session=' + encodeURIComponent(sessionId), {
      headers: { authorization: 'Bearer ' + token },
      cache: 'no-store',
    })
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (body) {
        var target = body && body.sessionId;
        // 等待期间用户可能已经切走了
        if (!target || target === sessionId || currentSessionId() !== sessionId) {
          return;
        }
        keepShellFor(sessionId, target);
        navigateTo('/session/' + encodeURIComponent(target));
      })
      .catch(function () { /* 下次再试 */ })
      .finally(function () { followBusy = false; });
  }

  // 侧栏“对话”列表只在打开标签时拉一次，这里用实时更新的项目列表补上最新时间和新会话，
  // 再按时间重新排序。由 recent-fix.mjs 改过的主程序在渲染这个列表前调用。
  // rows 是服务端给的列表（已合并过标题），projects 是项目列表；没有变化就返回原数组，避免重渲染。
  function timeOf(value) {
    var time = Date.parse(value || '');
    return isNaN(time) ? 0 : time;
  }

  window.__cloudcliMergeRecent = function (projects, rows) {
    if (!Array.isArray(projects) || !Array.isArray(rows) || rows.length === 0) {
      return rows;
    }
    // 只补比列表里最新一条还新的会话：这些是拉取列表之后才有动静的。
    // 更旧的要么在后面的分页里，要么已经被归档（项目列表要刷新才会去掉它们），都不该塞进来。
    var newest = 0;
    rows.forEach(function (row) { newest = Math.max(newest, timeOf(row.lastActivity)); });

    var live = new Map();
    // 每个项目已经加载到多旧：一条会话落在这个范围里却不在项目列表中，说明它已经被归档或删除
    // （比如 Claude Code 把对话接续到了新 ID，旧的被 session-fix 隐藏）。范围外的可能只是还没加载。
    var coverage = new Map();
    projects.forEach(function (project) {
      var oldest = Infinity;
      (project.sessions || []).forEach(function (session) {
        if (session && session.id != null) {
          live.set(String(session.id), { session: session, project: project });
          oldest = Math.min(oldest, timeOf(session.lastActivity));
        }
      });
      if (project.projectId != null && oldest !== Infinity) {
        var loadedAll = !(project.sessionMeta && project.sessionMeta.hasMore);
        coverage.set(String(project.projectId), loadedAll ? -Infinity : oldest);
      }
    });
    function vanished(row) {
      var from = row.projectId == null ? undefined : coverage.get(String(row.projectId));
      return from !== undefined && timeOf(row.lastActivity) >= from;
    }

    var changed = false;
    var seen = new Set();
    var merged = [];
    rows.forEach(function (row) {
      if (seen.has(row.sessionId)) {
        changed = true; // 加载更多时，排序变化可能让同一条出现两次
        return;
      }
      seen.add(row.sessionId);
      var hit = live.get(String(row.sessionId));
      if (!hit && vanished(row)) {
        changed = true;
        return;
      }
      var at = hit && hit.session.lastActivity;
      if (at && timeOf(at) > timeOf(row.lastActivity)) {
        row = Object.assign({}, row, { lastActivity: at });
        changed = true;
      }
      merged.push(row);
    });
    live.forEach(function (hit, id) {
      var at = hit.session.lastActivity;
      if (seen.has(id) || !at || timeOf(at) <= newest) {
        return;
      }
      var summary = typeof hit.session.summary === 'string' ? hit.session.summary.trim() : '';
      merged.push({
        sessionId: id,
        provider: hit.session.__provider || hit.session.provider || 'claude',
        projectId: hit.project.projectId != null ? hit.project.projectId : null,
        projectDisplayName: hit.project.displayName || hit.project.path || '',
        sessionTitle: summary || id, // 和服务端一样，没有标题时显示 ID
        lastActivity: at,
      });
      changed = true;
    });
    if (!changed) {
      return rows;
    }
    return merged.sort(function (a, b) {
      return timeOf(b.lastActivity) - timeOf(a.lastActivity) || (a.sessionId < b.sessionId ? 1 : -1);
    });
  };

  // 让 React Router 跳到另一个地址，和点链接一样（它监听 popstate）。
  // usr 是 React Router 的 location.state；主页用 { localHome: true } 标记自己的地址。
  function navigateTo(path, usr) {
    var state = history.state || {};
    history.pushState({ usr: usr || null, key: Math.random().toString(36).slice(2, 10), idx: (state.idx || 0) + 1 }, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  }

  // ---------- 打开项目时继续最近的对话，不自动新开 ----------
  // 选中一个项目而没有选会话时，Shell 标签页会马上在项目里启动一个全新的 claude。入口很多
  // （主页、git 面板的 worktree 切换、刷新后恢复上次的项目……），所以在最后一关拦：Shell 的
  // WebSocket 要发“新对话”的 init 时，如果项目有会话，就不发，改为跳到最近的那条会话。
  // 跳过去以后 Shell 会为那条会话重新连接。明确点了“新对话”的，先调用 allowNewSession 放行。
  // attachKey：回到一个还没有会话 ID 的新对话标签时，接回它对应的那个终端；不给就是开一个全新的 Claude。
  var newSessionAllowed = { projectPath: null, until: 0, attachKey: null };

  // proposalId：主页快速对话登记的开场白（launcher /__local/quick-prompt），带在这次新对话的 init 里。
  function allowNewSession(projectPath, attachKey, proposalId) {
    newSessionAllowed = { projectPath: projectPath, until: Date.now() + 15000, attachKey: attachKey || null, proposalId: proposalId || null };
  }

  // 主页开着时 Shell 不连接：主页的地址是 /，刷新主页时主程序会恢复上次的项目并让 Shell 连上，
  // 不拦的话会在主页后面打开（甚至重新启动）一个对话。页面一开始就在 / 时也算主页（workspace-ui.js 随后会打开主页）。
  var homeMode = startedAtHome;
  function setHomeMode(on) {
    homeMode = Boolean(on);
  }

  function latestSessionOf(project) {
    var sessions = (project && project.sessions) || [];
    var latest = null;
    sessions.forEach(function (session) {
      if (session && session.id != null && (!latest || timeOf(session.lastActivity) > timeOf(latest.lastActivity))) {
        latest = session;
      }
    });
    return latest;
  }

  function isNewClaudeInit(message) {
    return !message.hasSession && !message.isPlainShell && !message.initialCommand && message.provider !== 'plain-shell';
  }

  // 明确要的新对话：标上 localFresh（launcher 一定开新终端，不会接回之前的新对话终端）或 localAttachKey。
  var lastAllowed = { projectPath: null, at: 0 };
  function takeNewSessionAllowance(message) {
    if (!isNewClaudeInit(message) || newSessionAllowed.projectPath !== message.projectPath
      || Date.now() >= newSessionAllowed.until) {
      return false;
    }
    if (newSessionAllowed.attachKey) {
      message.localAttachKey = newSessionAllowed.attachKey;
    } else {
      message.localFresh = true;
      if (newSessionAllowed.proposalId) { message.localProposal = newSessionAllowed.proposalId; }
    }
    newSessionAllowed = { projectPath: null, until: 0, attachKey: null, proposalId: null };
    lastAllowed = { projectPath: message.projectPath, at: Date.now() };
    return true;
  }

  // 刚放行过一个新对话，紧跟着又来一条同项目的新对话 init：是同一次打开的重复连接（见下面 installShellSocketGuard），
  // 不能当成“打开项目时自动开的新对话”转去最近的对话（以前就是这样跳回了旧对话）。原样发出去，
  // launcher 按“项目 + default”接回刚开的那个新对话终端。
  function isDuplicateNewInit(message) {
    return isNewClaudeInit(message) && !message.forceRestart && lastAllowed.projectPath === message.projectPath
      && Date.now() - lastAllowed.at < 5000;
  }

  // 返回 true 表示拦下这条 init。
  function redirectNewSession(message) {
    if (!isNewClaudeInit(message) || message.forceRestart) {
      return false;
    }
    var project = selectedProject();
    var latest = project && (project.fullPath === message.projectPath || project.path === message.projectPath)
      ? latestSessionOf(project) : null;
    if (!latest) {
      return false; // 项目还没有会话，只能新开
    }
    navigateTo('/session/' + encodeURIComponent(latest.id));
    return true;
  }

  // ---------- Shell 里 Ctrl+V 粘贴图片 ----------
  // CloudCLI 把 Ctrl+V / Cmd+V 都改成读剪贴板里的文字再发给终端；剪贴板里是图片时读到空字符串，
  // 就发出一条空输入，Claude Code 什么也收不到。原生终端里 Ctrl+V 是把 \x16 发给 Claude，
  // 由它自己去读 Mac 剪贴板里的图片。网页开在这台 Mac 上时（剪贴板就是服务器的剪贴板），
  // 把这条空输入换成 \x16，效果和原生终端一样。从别的设备访问时剪贴板不是同一个，不处理。
  var PASTE_EMPTY = JSON.stringify({ type: 'input', data: '' });
  var PASTE_IMAGE = JSON.stringify({ type: 'input', data: '\x16' });
  var browserOnServer = typeof window.__cloudcliOnThisMac === 'boolean' ? window.__cloudcliOnThisMac
    : location.hostname === 'localhost' || location.hostname === '127.0.0.1';

  // ---------- 拖动选字中断、Cmd 快捷键 ----------
  // 主程序每打开一个 Shell 终端就调用一次（见 shell-terminal.mjs）。
  var terminals = [];
  var terminalHooks = []; // 见 path-links.js
  var MOUSE_LEVEL = { none: 0, x10: 1, vt200: 2, drag: 3, any: 4 };
  var MOUSE_MODES = { 9: 1, 1000: 2, 1002: 3, 1003: 4 };
  var mouseHeld = false;
  window.addEventListener('mousedown', function () { mouseHeld = true; }, true);
  window.addEventListener('mouseup', function (event) { mouseHeld = event.buttons !== 0; }, true);
  window.addEventListener('blur', function () { mouseHeld = false; });

  // 终端底色换成 Claude 的配色（和 workspace-ui.js 里的页面配色、阅读视图一致），其他颜色用主程序的。
  // 主程序切换深浅色时会把主题整个换回它自己的，所以切换后再改一次。
  var TERMINAL_BACKGROUND = { dark: '#262624', light: '#faf9f5' };
  // 深浅按主程序给终端设的前景色判断（浅色字就是深色主题），不看页面的 class：两者切换有先后，按 class 会配出浅底浅字。
  function lightText(color) {
    var match = /^#([0-9a-f]{6})$/i.exec(String(color || ''));
    if (!match) { return document.documentElement.classList.contains('dark'); }
    var value = parseInt(match[1], 16);
    return 0.2126 * (value >> 16) + 0.7152 * ((value >> 8) & 255) + 0.0722 * (value & 255) > 128;
  }
  function applyTerminalColors(terminal) {
    var theme = terminal.options.theme || {};
    var background = TERMINAL_BACKGROUND[lightText(theme.foreground) ? 'dark' : 'light'];
    if (theme.background === background) { return; }
    terminal.options.theme = Object.assign({}, theme, { background: background, cursorAccent: background });
  }
  new MutationObserver(function () {
    [100, 600].forEach(function (delay) { // 主程序换主题在 class 之后，等它换完再改
      setTimeout(function () {
        terminals.forEach(function (terminal) { if (terminal.element && terminal.element.isConnected) { applyTerminalColors(terminal); } });
      }, delay);
    });
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

  var terminalTouchMove = null; // 见 installTouchScroll
  var terminalTouchEnd = null; // 见 installTouchSelection

  window.__cloudcliTerminalOpened = function (terminal) {
    terminals = terminals.filter(function (item) { return item.element && item.element.isConnected; });
    terminals.push(terminal);
    if (terminal.element) {
      if (terminalTouchMove) { terminal.element.addEventListener('touchmove', terminalTouchMove, { passive: false }); }
      if (terminalTouchEnd) { (terminal.element.parentElement || terminal.element).addEventListener('touchend', terminalTouchEnd, { passive: false }); }
      applyTerminalColors(terminal);
    }
    terminal.onResize(resendSizeSoon); // 主程序没把新大小发出去也能补上
    terminal.onData(function (data) { if (data.indexOf('\r') !== -1) { followSoon(); } });
    terminalHooks.forEach(function (hook) { hook(terminal); });
    keepKeyboardWhileSelecting(terminal);
    // Claude 空闲一会儿后再收到输入，会把鼠标模式重发一遍（1000、1002、1003）。xterm 处理到 1000 时
    // 以为不再需要拖动事件，拆掉正在进行的拖动，后面的 1003 也不会接回来，选区就停在半路。
    // 按着鼠标时，不高于当前级别的鼠标模式直接忽略，最后的状态是一样的。
    terminal.parser.registerCsiHandler({ prefix: '?', final: 'h' }, function (params) {
      if (!mouseHeld && !touchSelecting(terminal)) { return false; }
      var current = MOUSE_LEVEL[terminal.modes.mouseTrackingMode] || 0;
      return params.length > 0 && params.every(function (mode) {
        return MOUSE_MODES[mode] && MOUSE_MODES[mode] <= current;
      });
    });
  };

  // ---------- 手机上长按选字时键盘弹出又收起 ----------
  // 选字是主程序做的：按住 0.6 秒选中一个词，再拖两头的圆点。有三处会打断它：
  // - 安卓长按半秒左右会发 contextmenu，xterm 把它当右键，给输入框焦点，键盘弹出来；
  // - 开始选字时主程序让输入框失去焦点，键盘收起，屏幕高度一变 Claude 就整个重画，选的字跑到别处；
  // - Claude 重发鼠标模式时 xterm 会清掉选区（和上面拖动选字是同一个原因），松手就被当成普通点击，键盘又弹出来。
  // 改成选字期间键盘保持原样：开着就开着，关着就关着。点一下终端仍然会弹出键盘。
  var LONG_TOUCH_MS = 450; // 比安卓的长按（约 500 毫秒）短一点
  var LONG_TOUCH_MOVE = 8;
  var KEYBOARD_MIN = 120; // 可见高度少了这么多，就是键盘开着
  var termTouch = null; // 正按在终端上的手指：{ at, x, y, moved }
  var lastTermTouchAt = -Infinity;
  var longTouched = false; // 最近一次按终端是长按，现在的选区是手指选的
  var tallest = { width: 0, height: 0 };

  function viewHeight() { return window.visualViewport ? window.visualViewport.height : window.innerHeight; }

  function noteHeight() {
    if (tallest.width !== window.innerWidth) { tallest = { width: window.innerWidth, height: 0 }; } // 转了屏幕
    tallest.height = Math.max(tallest.height, viewHeight());
  }

  function keyboardOpen() {
    noteHeight();
    return tallest.height - viewHeight() > KEYBOARD_MIN;
  }

  function touchSelecting(terminal) {
    return Boolean(termTouch) || (longTouched && terminal.hasSelection());
  }

  function keepKeyboardWhileSelecting(terminal) {
    var input = terminal.textarea;
    if (!input) { return; }
    // 键盘没开着时照常失去焦点：不会改变屏幕高度，之后点一下终端才能再弹出键盘。
    input.blur = function () {
      if (termTouch && keyboardOpen()) { return; }
      HTMLElement.prototype.blur.call(input);
    };
  }

  function installTouchSelection() {
    noteHeight();
    window.addEventListener('resize', noteHeight);
    document.addEventListener('touchstart', function (event) {
      var inside = event.target.closest && event.target.closest('.xterm, .shell-mobile-selection-overlay');
      termTouch = null;
      if (!inside) { return; }
      lastTermTouchAt = performance.now();
      if (event.touches.length !== 1) { return; }
      if (inside.classList.contains('xterm')) { longTouched = longTouched && hasTouchSelection(); }
      var touch = event.touches[0];
      termTouch = { at: lastTermTouchAt, x: touch.clientX, y: touch.clientY, moved: false, onText: inside.classList.contains('xterm') };
      var mine = termTouch;
      setTimeout(function () { if (termTouch === mine && !mine.moved && mine.onText) { longTouched = true; } }, LONG_TOUCH_MS);
    }, { capture: true, passive: true });
    document.addEventListener('touchmove', function (event) {
      if (!termTouch || longTouched) { return; }
      var touch = event.touches[0];
      if (Math.hypot(touch.clientX - termTouch.x, touch.clientY - termTouch.y) > LONG_TOUCH_MOVE) { termTouch.moved = true; }
    }, { capture: true, passive: true });
    function finish(event) {
      var touch = termTouch;
      if (!touch) { return; }
      lastTermTouchAt = performance.now();
      setTimeout(function () { if (termTouch === touch) { termTouch = null; } }, 0); // 等主程序处理完这次松手
    }
    // 长按松手：不让浏览器再补一次点击，否则终端得到焦点、弹出键盘。非 passive 的 touchend 会让别处滑动松手后的惯性等脚本，
    // 所以也只挂在终端（连同选字的浮层）的容器上（见 __cloudcliTerminalOpened）。
    terminalTouchEnd = function (event) {
      var touch = termTouch;
      if (touch && !touch.moved && performance.now() - touch.at >= LONG_TOUCH_MS && event.cancelable) { event.preventDefault(); }
    };
    document.addEventListener('touchend', finish, { capture: true, passive: true });
    document.addEventListener('touchcancel', finish, { capture: true, passive: true });
    window.addEventListener('contextmenu', function (event) {
      if (!event.target.closest || !event.target.closest('.xterm')) { return; }
      if (event.pointerType === 'touch' || termTouch || performance.now() - lastTermTouchAt < 1000) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
  }

  function hasTouchSelection() {
    return terminals.some(function (item) { return item.element && item.element.isConnected && item.hasSelection(); });
  }

  // ---------- 右侧吞字：网页终端和 Claude 的宽度对不上时自动修正 ----------
  // Claude 按终端（PTY）的宽度排版。网页终端变窄了、新宽度却没传到 Claude 时，Claude 仍按旧宽度画，右边几列就没了，
  // 宽字符会只剩半个。网页终端的大小一变，过一会儿就再报一次（Claude 那边没变时什么也不会发生），另外定时自查：
  // - fit：列数行数和窗口放得下的不一样；
  // - canvas：画布宽度没跟上列数；
  // - stale：全屏界面里有宽字符卡在最后一列，或者有自动折行的行（Claude 自己排版，从不靠终端折行）。
  // 修过的记在 localStorage 的 local-shell-repairs（最近 20 次），方便查原因。
  var shellSocket = null; // 最近发过 init / resize 的 Shell 连接
  var resendTimer = null;
  var RESEND_MS = 500;
  var CHECK_MS = 1000;
  var MAX_NUDGES = 2; // 同一大小下最多让 Claude 重画几次，免得真会折行的程序一直闪

  function liveTerminal() {
    return terminals.filter(function (item) {
      return item.element && item.element.isConnected && item.element.offsetWidth > 0;
    }).pop() || null;
  }

  function sendSize(cols, rows) {
    if (!shellSocket || shellSocket.readyState !== 1) { return false; }
    originalSend.call(shellSocket, JSON.stringify({ type: 'resize', cols: cols, rows: rows }));
    return true;
  }

  function resendSizeSoon() {
    clearTimeout(resendTimer);
    resendTimer = setTimeout(function () {
      var terminal = liveTerminal();
      if (terminal && !homeMode && !document.hidden) { sendSize(terminal.cols, terminal.rows); }
    }, RESEND_MS);
  }

  // 主程序发了 init 或 resize 之后调用。
  function noteShellSize(ws) {
    shellSocket = ws;
    resendSizeSoon();
  }

  // 切回这个窗口时也报一次：别的窗口或设备看过同一个对话，可能把宽度改成了它的。
  window.addEventListener('focus', resendSizeSoon);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { resendSizeSoon(); } });

  // 窗口放得下的列数行数，算法和 xterm 的 FitAddon 一样。
  function fittingSize(terminal) {
    var core = terminal._core;
    var cell = core._renderService.dimensions.css.cell;
    var box = getComputedStyle(terminal.element.parentElement);
    var own = getComputedStyle(terminal.element);
    if (!(cell.width > 0) || !(cell.height > 0)) { return null; }
    var width = parseInt(box.width, 10) - parseInt(own.paddingLeft, 10) - parseInt(own.paddingRight, 10) - core.viewport.scrollBarWidth;
    var height = parseInt(box.height, 10) - parseInt(own.paddingTop, 10) - parseInt(own.paddingBottom, 10);
    var cols = Math.floor(width / cell.width);
    var rows = Math.floor(height / cell.height);
    return cols > 10 && rows > 3 ? { cols: cols, rows: rows } : null;
  }

  function staleRows(terminal) {
    var buffer = terminal.buffer.active;
    if (buffer.type !== 'alternate') { return 0; }
    var count = 0;
    for (var y = 0; y < terminal.rows; y += 1) {
      var line = buffer.getLine(buffer.viewportY + y);
      var last = line && line.getCell(terminal.cols - 1);
      if (line && (line.isWrapped || (last && last.getWidth() === 2))) { count += 1; }
    }
    return count;
  }

  function recordRepair(kind, detail) {
    try {
      var list = JSON.parse(localStorage.getItem('local-shell-repairs') || '[]');
      list.push(Object.assign({ at: new Date().toISOString(), kind: kind, dpr: window.devicePixelRatio, width: window.innerWidth }, detail));
      localStorage.setItem('local-shell-repairs', JSON.stringify(list.slice(-20)));
    } catch (e) { /* 存不了不影响修正 */ }
  }

  var suspect = { kind: '', terminal: null }; // 连续两次查到同样的问题才修，避开正在改大小、正在重画的瞬间
  var nudged = { size: '', count: 0 };

  function checkShell() {
    var terminal = liveTerminal();
    if (!terminal || document.hidden || homeMode || mouseHeld || touchSelecting(terminal) || !shellSocket || shellSocket.readyState !== 1) {
      suspect.kind = '';
      return;
    }
    var render = terminal._core._renderService;
    var fit = fittingSize(terminal);
    var want = Math.round(terminal.cols * render.dimensions.css.cell.width);
    var shown = terminal.element.querySelector('.xterm-screen').offsetWidth;
    var size = terminal.cols + 'x' + terminal.rows;
    var kind = '';
    if (fit && (fit.cols !== terminal.cols || fit.rows !== terminal.rows)) {
      kind = 'fit';
    } else if (Math.abs(want - shown) > 1) {
      kind = 'canvas';
    } else if (staleRows(terminal)) {
      kind = 'stale';
    }
    var confirmed = kind && suspect.kind === kind && suspect.terminal === terminal;
    suspect = { kind: kind, terminal: terminal };
    if (!confirmed) { return; }
    suspect.kind = '';
    if (kind === 'fit') {
      recordRepair(kind, { from: size, to: fit.cols + 'x' + fit.rows });
      render.clear();
      terminal.resize(fit.cols, fit.rows);
      sendSize(fit.cols, fit.rows);
      noteShellSize(shellSocket);
    } else if (kind === 'canvas') {
      recordRepair(kind, { size: size, want: want, shown: shown });
      render.handleResize(terminal.cols, terminal.rows);
    } else {
      if (nudged.size !== size) { nudged = { size: size, count: 0 }; }
      if (nudged.count >= MAX_NUDGES) { return; }
      nudged.count += 1;
      recordRepair(kind, { size: size, rows: staleRows(terminal) });
      // 先少报一行再报回来，Claude 才会收到大小变化、整个重画
      if (sendSize(terminal.cols, terminal.rows - 1)) {
        setTimeout(function () { sendSize(terminal.cols, terminal.rows); }, 200);
      }
    }
  }

  setInterval(function () {
    try { checkShell(); } catch (e) { /* xterm 内部结构变了就不自查，Shell 照常用 */ }
  }, CHECK_MS);

  function terminalOf(target) {
    if (!target || !target.classList || !target.classList.contains('xterm-helper-textarea')) { return null; }
    return terminals.filter(function (item) { return item.element && item.element.contains(target); })[0] || null;
  }

  // Cmd+←、Cmd+→、Cmd+⌫：到行首、到行尾、删到行首（Ctrl+A、Ctrl+E、Ctrl+U）。xterm 默认不处理。
  var CMD_KEYS = { ArrowLeft: '\x01', ArrowRight: '\x05', Backspace: '\x15' };
  // Claude 全屏界面的选区是它自己画的，xterm 里没有选中内容，Cmd+C 就没反应。按 kitty 键盘协议把 Cmd+C 发给 Claude。
  var CMD_C = '\x1b[99;9u';

  window.addEventListener('keydown', function (event) {
    if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing) { return; }
    var terminal = terminalOf(event.target);
    if (!terminal) { return; }
    var key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (key === 'v') {
      // 主程序改成了自己读剪贴板：浏览器没授权、或者不是 HTTPS 时什么都粘不上。
      // 不让它处理，走浏览器自带的粘贴，不需要授权；xterm 收到 paste 事件会发给 Claude。
      event.stopImmediatePropagation();
      return;
    }
    var data = CMD_KEYS[key];
    if (key === 'c' && !terminal.hasSelection() && terminal.modes.mouseTrackingMode !== 'none') { data = CMD_C; }
    if (!data) { return; }
    event.preventDefault();
    event.stopImmediatePropagation();
    terminal.input(data, true);
  }, true);

  // 粘贴的不是文字（网页在这台 Mac 上打开，剪贴板就是这台 Mac 的）：
  //   - 在 Finder 里复制的文件：浏览器只给内容不给路径，问 launcher 要路径，像原生终端那样输入（带反斜杠转义）。
  //     Claude 看到图片文件的路径会把图片附上。
  //   - 只有图片（截图等）：和 Ctrl+V 一样发 \x16，由 Claude 自己去读剪贴板。
  function escapePath(value) {
    return value.replace(/[^A-Za-z0-9_\-.,\/:@%+=\u0080-￿]/g, '\\$&');
  }

  function clipboardFilePaths() {
    var token = '';
    try { token = localStorage.getItem('auth-token') || ''; } catch (e) { /* 没登录 */ }
    return fetch('/__local/clipboard-files', { method: 'POST', headers: { authorization: 'Bearer ' + token }, cache: 'no-store' })
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (body) { return body && Array.isArray(body.paths) ? body.paths : []; })
      .catch(function () { return []; }); // 老 launcher 没有这个接口：当作没有文件
  }

  // 拖进网页的文件在这台 Mac 上的路径：launcher 读拖拽剪贴板，和拖进来的名字、大小、修改时间对上才给（见 clipboard-files.mjs）。
  // 不在本机、对不上、老 launcher 时给空数组，调用的地方照旧上传。dataTransfer 只能在 drop 事件里读，所以先同步取出文件信息。
  function dragFilePaths(dataTransfer) {
    var files = dataTransfer && dataTransfer.files ? Array.prototype.slice.call(dataTransfer.files) : [];
    var items = (dataTransfer && dataTransfer.items) || [];
    var dropped = files.map(function (file, index) {
      var entry = items[index] && items[index].webkitGetAsEntry ? items[index].webkitGetAsEntry() : null;
      return { name: file.name, size: file.size, lastModified: file.lastModified, dir: Boolean(entry && entry.isDirectory) };
    });
    if (!browserOnServer || !dropped.length) { return Promise.resolve([]); }
    var token = '';
    try { token = localStorage.getItem('auth-token') || ''; } catch (e) { /* 没登录 */ }
    return fetch('/__local/drag-files', {
      method: 'POST', cache: 'no-store',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ files: dropped }),
    }).then(function (response) { return response.ok ? response.json() : null; })
      .then(function (body) { return body && Array.isArray(body.paths) && body.paths.length === dropped.length ? body.paths : []; })
      .catch(function () { return []; });
  }

  window.addEventListener('paste', function (event) {
    var terminal = browserOnServer && terminalOf(event.target);
    var data = event.clipboardData;
    if (!terminal || !data || data.getData('text/plain')) { return; }
    var hasImage = Array.prototype.some.call(data.items || [], function (item) { return /^image\//.test(item.type); });
    var hasFiles = Array.prototype.indexOf.call(data.types || [], 'Files') !== -1;
    if (!hasImage && !hasFiles) { return; }
    event.preventDefault();
    event.stopImmediatePropagation();
    clipboardFilePaths().then(function (paths) {
      if (paths.length) {
        terminal.paste(paths.map(escapePath).join(' ') + ' '); // paste 会按终端模式加上括号粘贴标记
      } else if (hasImage) {
        terminal.input('\x16', true);
      }
    });
  }, true);

  // ---------- Bypass 要真的重启 Claude ----------
  // Refresh（原 Restart）和断线后的“继续”都会发强制重启，launcher 改成了 Claude 还在运行就只接上，
  // 免得杀掉别的设备正在用的 Claude。但 Bypass 只能在启动 Claude 时加上参数，切换后必须真的重启。
  // 主程序切换 Bypass 也是走同一个强制重启，所以记下刚点过 Bypass，接下来那次强制重启标上 localRestart。
  var bypassClickedAt = 0;
  var BYPASS_WINDOW_MS = 15000;
  document.addEventListener('click', function (event) {
    var button = event.target && event.target.closest ? event.target.closest('button[aria-pressed]') : null;
    if (button && button.querySelector('svg.lucide-shield, svg.lucide-shield-off')) {
      bypassClickedAt = Date.now();
    }
  }, true);

  function markBypassRestart(message) {
    if (!message.forceRestart || Date.now() - bypassClickedAt > BYPASS_WINDOW_MS) { return false; }
    bypassClickedAt = 0;
    message.localRestart = true;
    return true;
  }

  var originalSend = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    if (this.__localSide) { return originalSend.apply(this, arguments); }
    if (typeof data === 'string' && /\/shell$/.test(new URL(this.url).pathname)) {
      if (data.indexOf('{"type":"resize"') === 0) { noteShellSize(this); }
      if (data === PASTE_EMPTY && browserOnServer) {
        return originalSend.call(this, PASTE_IMAGE);
      }
      if (data.indexOf('"init"') !== -1) {
        try {
          var message = JSON.parse(data);
          if (message.type === 'init') {
            if (takeNewSessionAllowance(message)) { noteShellSize(this); return originalSend.call(this, JSON.stringify(message)); }
            if (isDuplicateNewInit(message)) { noteShellSize(this); return originalSend.apply(this, arguments); }
            if (homeMode) { return; } // 主页开着：不连接
            if (redirectNewSession(message)) { return; }
            noteShellSize(this);
            if (markBypassRestart(message)) { return originalSend.call(this, JSON.stringify(message)); }
          }
        } catch (e) { /* 解析不了就照常发送 */ }
      }
    }
    return originalSend.apply(this, arguments);
  };

  // ---------- Shell 切换对话时只开一条连接 ----------
  // 主程序的 Shell 切换对话时先关掉旧连接、马上开新连接。旧连接的 close 事件是之后才到的，它的处理函数
  // 会把“正在连接”“已连接”这些状态清掉，主程序以为没连上，于是又开一条：每次切换都有两条连接、发两次 init。
  // 两条都接回同一个对话时看不出来；新对话时第二条会被当成另一个新对话，跳回旧对话、开出两个终端，
  // 关掉其中一个标签，另一个就显示 Process exited with code 129。
  // 改成：已经有更新的 Shell 连接（还开着或正在连）时，旧连接的 close / error 处理函数不再执行。
  function isShellUrl(value) {
    try { return /\/shell$/.test(new URL(String(value), location.href).pathname); } catch (e) { return false; }
  }

  var OriginalWebSocket = window.WebSocket; // 侧栏终端（side.js）用原版，不进下面的 Shell 连接处理
  function installShellSocketGuard() {
    var NativeWebSocket = window.WebSocket;
    var latestShell = null;

    function superseded(ws) {
      return Boolean(latestShell) && latestShell !== ws && latestShell.readyState <= 1; // CONNECTING 或 OPEN
    }

    function guard(ws, type) {
      var handler = null;
      Object.defineProperty(ws, 'on' + type, {
        configurable: true,
        get: function () { return handler; },
        set: function (fn) { handler = typeof fn === 'function' ? fn : null; },
      });
      NativeWebSocket.prototype.addEventListener.call(ws, type, function (event) {
        if (handler && !superseded(ws)) { handler.call(ws, event); }
      });
    }

    function ShellAwareWebSocket(url, protocols) {
      var ws = arguments.length > 1 ? new NativeWebSocket(url, protocols) : new NativeWebSocket(url);
      if (isShellUrl(url)) {
        latestShell = ws;
        guard(ws, 'close');
        guard(ws, 'error');
        // 终端断了（比如在别的设备上关掉了这个标签）：让标签栏马上看一眼，不等下一轮
        NativeWebSocket.prototype.addEventListener.call(ws, 'close', function () {
          setTimeout(function () { window.dispatchEvent(new Event('local-shell-closed')); }, 300);
        });
      }
      return ws;
    }
    ShellAwareWebSocket.prototype = NativeWebSocket.prototype;
    ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (name) {
      Object.defineProperty(ShellAwareWebSocket, name, { value: NativeWebSocket[name] });
    });
    window.WebSocket = ShellAwareWebSocket;
  }
  installShellSocketGuard(); // 要在主程序第一次连接之前装上，所以不等 DOMContentLoaded

  // 给 workspace-ui.js（标签栏、主页、文件目录）用的公共函数。
  window.__cloudcliLocal = {
    ALLOWED_TABS: ALLOWED_TABS,
    currentSessionId: currentSessionId,
    activeTab: activeTab,
    walkReact: walkReact,
    findInReact: findInReact,
    selectedProject: selectedProject,
    setAppTab: setAppTab,
    navigateTo: navigateTo,
    allowNewSession: allowNewSession,
    setHomeMode: setHomeMode,
    NativeWebSocket: OriginalWebSocket,
    startedAtHome: startedAtHome,
    bootWait: bootWait,
    bootReady: bootReady,
    bootWaiting: function (name) { return Boolean(bootWaits[name]); },
    latestSessionOf: latestSessionOf,
    timeOf: timeOf,
    onThisMac: function () { return browserOnServer; },
    keepShellFor: keepShellFor,
    escapePath: escapePath,
    clipboardFilePaths: clipboardFilePaths,
    dragFilePaths: dragFilePaths,
    shellConnected: function () { return Boolean(shellSocket) && shellSocket.readyState === 1; },
    // 已经打开的和以后打开的每个 Shell 终端都调用一次 hook
    eachTerminal: function (hook) { terminalHooks.push(hook); terminals.forEach(hook); },
  };

  function start() {
    installStyle();
    installTouchScroll();
    installTouchSelection();
    installImeReset();
    setInterval(followShell, 3000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
