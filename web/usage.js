// 由 launcher.mjs 注入（defer），在 workspace-ui.js 之后执行。
// 套餐用量：顶栏右边一个小圆环（最紧的那一项），点开看 5 小时、每周、分模型的用量和“什么在占用额度”。
// 数据是 launcher 临时问 Claude Code 的（见 claude-info.mjs），不耗额度。输入框里打 /usage 也打开这里。
(function () {
  'use strict';
  var L = window.__cloudcliLocal;
  if (!L || !L.ui) { return; }
  var ui = L.ui;
  var el = ui.el;
  var EVERY = 5 * 60000;
  var state = { data: null, detail: null, error: '', loading: false, period: 'day', at: 0, open: null };

  var KINDS = { session: '当前 5 小时', weekly_all: '本周 · 全部模型' };
  // “什么在占用额度”：按 key 翻成中文，不认识的照原文显示
  var TIPS = {
    long_context: ['上下文很长的请求', '换任务时用 /clear 开新对话'],
    subagent_heavy: ['用了很多子智能体的会话', '看看它们用的是哪个模型（按整个会话算）'],
    cron: ['连续活跃 8 小时以上的会话', '按整个会话算'],
    high_parallel: ['同时开着好几个会话', '少开几个一起跑'],
    agent: ['子智能体', '看看它们用的是哪个模型'],
    mcp_server: ['MCP 服务', '不用的时候关掉'],
  };

  function label(limit) { return KINDS[limit.kind] || (limit.model ? '本周 · ' + limit.model : limit.kind); }
  function level(percent) {
    var meter = (state.data && state.data.meter) || { warning: 75, critical: 90 };
    return percent >= meter.critical ? 'critical' : percent >= meter.warning ? 'warning' : 'normal';
  }
  function expired(limit) { return limit.resetsAt && Date.parse(limit.resetsAt) <= Date.now(); }

  function until(value) {
    var at = Date.parse(value);
    if (!at) { return ''; }
    var minutes = Math.round((at - Date.now()) / 60000);
    if (minutes <= 0) { return '已重置'; }
    var date = new Date(at);
    var clock = String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
    var days = Math.round((new Date(date).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
    var day = days === 0 ? '今天 ' : days === 1 ? '明天 ' : (date.getMonth() + 1) + ' 月 ' + date.getDate() + ' 日 ';
    var left = minutes < 60 ? minutes + ' 分钟' : minutes < 1440 ? Math.floor(minutes / 60) + ' 小时 ' + minutes % 60 + ' 分' : Math.floor(minutes / 1440) + ' 天 ' + Math.floor(minutes % 1440 / 60) + ' 小时';
    return day + clock + ' 重置，还有 ' + left;
  }

  function load(options) {
    if (state.loading) { return; }
    var detail = Boolean(options && options.detail);
    state.loading = true;
    render();
    ui.api('/__local/usage?' + (options && options.fresh ? 'fresh=1&' : '') + (detail ? 'detail=1' : '')).then(function (result) {
      if (result.ok && result.body) {
        state.data = result.body;
        state.at = result.body.at || Date.now();
        state.error = '';
        if (result.body.causes) { state.detail = result.body.causes; }
      } else if (result.status !== 401) {
        state.error = result.status === 404 || !result.body ? '要重启 launcher 才有用量' : ui.errorText(result, '没查到用量');
      }
    }, function () { state.error = '没查到用量'; }).finally(function () {
      state.loading = false;
      render();
      // 面板开着但还没有“什么在占用额度”：接着查
      if (state.open && !state.detail && !state.error && !detail) { load({ detail: true }); }
    });
  }

  // ---------- 顶栏的小圆环 ----------
  function ring(percent) {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('aria-hidden', 'true');
    [['lu-track', 1], ['lu-fill', Math.max(0.001, Math.min(100, percent) / 100)]].forEach(function (part) {
      var circle = document.createElementNS(ns, 'circle');
      circle.setAttribute('class', part[0]);
      circle.setAttribute('cx', 10);
      circle.setAttribute('cy', 10);
      circle.setAttribute('r', 7.5);
      circle.setAttribute('pathLength', 100);
      circle.setAttribute('stroke-dasharray', part[1] * 100 + ' 100');
      svg.appendChild(circle);
    });
    return svg;
  }

  function syncButton() {
    var bar = document.getElementById('local-tabs');
    if (!bar) { return; }
    var button = bar.querySelector('.lt-usage');
    if (!button) {
      button = el('button', { type: 'button', class: 'lt-usage', hidden: true, onclick: function () { toggle(button); } });
      bar.insertBefore(button, bar.querySelector('.lt-upload'));
    }
    var limits = state.data && state.data.available ? state.data.limits.filter(function (limit) { return !expired(limit); }) : [];
    var top = limits.slice().sort(function (a, b) { return b.percent - a.percent; })[0];
    button.hidden = !top;
    if (!top) { return; }
    var signature = top.percent + label(top) + limits.map(function (limit) { return limit.percent; }).join();
    if (button.dataset.signature === signature) { return; }
    button.dataset.signature = signature;
    button.className = 'lt-usage lu-' + level(top.percent);
    button.title = '套餐用量\n' + limits.map(function (limit) { return label(limit) + '：' + Math.round(limit.percent) + '%'; }).join('\n');
    button.setAttribute('aria-label', '套餐用量，' + label(top) + ' ' + Math.round(top.percent) + '%');
    button.replaceChildren(ring(top.percent), el('span', { text: Math.round(top.percent) + '%' }));
  }

  // ---------- 面板 ----------
  function body() {
    var data = state.data;
    if (!data) { return [el('div', { class: 'lu-note', text: state.error || '正在问 Claude Code…' })]; }
    if (!data.available) { return [el('div', { class: 'lu-note', text: '现在的登录方式没有套餐用量（比如用的是 API 密钥）。' })]; }
    var nodes = data.limits.map(function (limit) {
      var percent = expired(limit) ? 0 : limit.percent;
      return el('div', { class: 'lu-limit lu-' + level(percent) }, [
        el('div', { class: 'lu-row' }, [el('span', { class: 'lu-name', text: label(limit) }), el('span', { class: 'lu-percent', text: Math.round(percent) + '%' })]),
        el('div', { class: 'lu-bar' }, [el('span', { style: 'width:' + Math.min(100, percent) + '%' })]),
        limit.resetsAt ? el('div', { class: 'lu-sub', text: until(limit.resetsAt) }) : null,
      ]);
    });
    if (data.extra) {
      var money = function (value) { return value == null ? '不限' : (value / Math.pow(10, data.extra.decimals)).toFixed(2) + ' ' + data.extra.currency; };
      nodes.push(el('div', { class: 'lu-sub', text: '额外用量：已用 ' + money(data.extra.used || 0) + '，上限 ' + money(data.extra.limit) }));
    }
    nodes.push(el('div', { class: 'lu-section' }, [
      el('span', { text: '什么在占用额度' }),
      el('span', { class: 'lu-switch' }, [['day', '24 小时'], ['week', '7 天']].map(function (item) {
        return el('button', { type: 'button', class: state.period === item[0] ? 'active' : '', text: item[1], onclick: function () { state.period = item[0]; render(); } });
      })),
    ]));
    var causes = state.detail && state.detail[state.period];
    if (!causes) {
      nodes.push(el('div', { class: 'lu-note', text: state.loading ? '正在看这台电脑上的会话记录…' : '没有数据' }));
    } else {
      nodes.push(el('div', { class: 'lu-sub', text: causes.requests + ' 次请求，' + causes.sessions + ' 个会话。只算这台电脑，各项会重叠。' }));
      causes.tips.forEach(function (tip) {
        var known = TIPS[tip.key];
        nodes.push(el('div', { class: 'lu-cause', title: [tip.title, tip.detail].filter(Boolean).join(' · ') }, [
          el('span', { class: 'lu-cause-percent', text: tip.percent + '%' }),
          el('span', { class: 'lu-cause-text' }, [el('span', { text: known ? known[0] : tip.title }), el('span', { class: 'lu-sub', text: known ? known[1] : tip.detail })]),
        ]));
      });
      causes.groups.forEach(function (group) {
        nodes.push(el('div', { class: 'lu-group' }, [el('span', { class: 'lu-sub', text: group.label }),
          el('span', { text: group.items.map(function (item) { return item.name + ' ' + item.percent + '%'; }).join('，') })]));
      });
    }
    var minutes = Math.floor((Date.now() - state.at) / 60000);
    nodes.push(el('div', { class: 'lu-foot' }, [
      el('span', { class: 'lu-sub', text: state.error || (state.loading ? '更新中…' : (minutes < 1 ? '刚刚' : minutes + ' 分钟前') + '更新' + (data.plan ? ' · ' + data.plan.charAt(0).toUpperCase() + data.plan.slice(1) + ' 套餐' : '')) }),
      el('button', { type: 'button', class: 'lu-refresh', disabled: state.loading, text: '刷新', onclick: function () { load({ fresh: true, detail: true }); } }),
    ]));
    return nodes;
  }

  function render() {
    syncButton();
    if (state.open) { state.open.refresh(); }
  }

  function popover() {
    var box = el('div', { class: 'lu-pop', role: 'dialog', 'aria-label': '套餐用量' });
    function close() {
      box.remove();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', onKey, true);
      state.open = null;
    }
    function outside(event) { if (!box.contains(event.target) && !(event.target.closest && event.target.closest('.lt-usage'))) { close(); } }
    function onKey(event) { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } }
    document.body.appendChild(box);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', onKey, true);
    return { close: close, refresh: function () { box.replaceChildren.apply(box, [el('div', { class: 'lu-title', text: '套餐用量' })].concat(body()).filter(Boolean)); } };
  }

  function open() {
    if (state.open) { return; }
    if (ui.isMobile()) {
      state.open = ui.openSheet({ title: '套餐用量', render: function () { return el('div', { class: 'lu-sheet' }, body()); }, onClose: function () { state.open = null; } });
    } else {
      state.open = popover();
    }
    render();
    load({ detail: true, fresh: Date.now() - state.at > 60000 });
  }
  function toggle() { if (state.open) { state.open.close(); } else { open(); } }

  var style = document.createElement('style');
  style.textContent = [
    '.lt-usage { flex: none; display: inline-flex; align-items: center; gap: 5px; height: 32px; padding: 0 8px; border: 0; border-radius: 8px; background: transparent;',
    '  color: hsl(var(--muted-foreground)); font: inherit; font-size: 12px; font-variant-numeric: tabular-nums; cursor: pointer; --lu: hsl(var(--muted-foreground)); }',
    '.lt-usage[hidden] { display: none; }',
    '.lt-usage:hover { background: hsl(var(--accent)); color: hsl(var(--foreground)); }',
    '.lt-usage svg { width: 17px; height: 17px; transform: rotate(-90deg); }',
    '.lt-usage circle { fill: none; stroke-width: 3; }',
    '.lt-usage .lu-track { stroke: hsl(var(--border)); }',
    '.lt-usage .lu-fill { stroke: var(--lu); stroke-linecap: round; }',
    '.lu-warning { --lu: #d97757; } .lu-critical { --lu: #d64545; } .lu-normal { --lu: #5b9a6f; }',
    '.lt-usage.lu-warning, .lt-usage.lu-critical { color: var(--lu); }',
    '.lu-pop { position: fixed; top: calc(var(--local-tabs-h, 38px) + 6px); right: 12px; z-index: 70; width: 340px; max-height: calc(100vh - 70px); overflow-y: auto; padding: 14px 16px;',
    '  border: 1px solid hsl(var(--border)); border-radius: 14px; background: hsl(var(--popover, var(--background))); color: hsl(var(--foreground)); box-shadow: 0 12px 40px rgb(0 0 0 / .28); font-size: 13.5px; }',
    '.lu-title { font-weight: 600; margin-bottom: 12px; }',
    '.lu-sheet { padding: 4px 4px 12px; font-size: 15px; }',
    '.lu-limit { margin-bottom: 14px; }',
    '.lu-row { display: flex; justify-content: space-between; gap: 12px; margin-bottom: 5px; }',
    '.lu-percent { font-variant-numeric: tabular-nums; font-weight: 600; }',
    '.lu-limit:is(.lu-warning, .lu-critical) .lu-percent { color: var(--lu); }',
    '.lu-bar { height: 6px; border-radius: 3px; background: hsl(var(--border)); overflow: hidden; }',
    '.lu-bar span { display: block; height: 100%; border-radius: 3px; background: var(--lu); transition: width .3s ease; }',
    '.lu-sub, .lu-note { color: hsl(var(--muted-foreground)); font-size: .88em; }',
    '.lu-limit .lu-sub { margin-top: 4px; }',
    '.lu-section { display: flex; align-items: center; justify-content: space-between; margin: 4px 0 8px; padding-top: 12px; border-top: 1px solid hsl(var(--border)); font-weight: 600; }',
    '.lu-switch { display: inline-flex; padding: 2px; border-radius: 8px; background: hsl(var(--muted)); }',
    '.lu-switch button { border: 0; border-radius: 6px; padding: 3px 9px; background: transparent; color: hsl(var(--muted-foreground)); font: inherit; font-weight: 400; font-size: 12px; cursor: pointer; }',
    '.lu-switch button.active { background: hsl(var(--background)); color: hsl(var(--foreground)); }',
    '.lu-cause { display: flex; gap: 10px; padding: 6px 0; }',
    '.lu-cause-percent { flex: none; width: 3em; text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; }',
    '.lu-cause-text { min-width: 0; display: flex; flex-direction: column; gap: 1px; }',
    '.lu-group { display: flex; gap: 10px; padding: 4px 0; overflow-wrap: anywhere; }',
    '.lu-group .lu-sub { flex: none; width: 5.5em; }',
    '.lu-foot { display: flex; align-items: center; justify-content: space-between; margin-top: 10px; padding-top: 10px; border-top: 1px solid hsl(var(--border)); }',
    '.lu-refresh { border: 1px solid hsl(var(--border)); border-radius: 8px; padding: 4px 12px; background: transparent; color: inherit; font: inherit; font-size: 12.5px; cursor: pointer; }',
    '.lu-refresh:disabled { opacity: .5; cursor: default; }',
    '@media (max-width: 767px) { .lt-usage { height: 38px; padding: 0 6px; } .lu-refresh { padding: 8px 16px; font-size: 14px; } .lu-switch button { padding: 7px 12px; font-size: 13px; } }',
  ].join('\n');
  document.head.appendChild(style);

  L.usage = { open: open };
  // 登录之后才有顶栏；页面看不见时不查
  setInterval(function () {
    if (document.hidden || !document.getElementById('local-tabs')) { return; }
    syncButton();
    if (!state.loading && Date.now() - Math.max(state.at, state.tried || 0) > EVERY) { state.tried = Date.now(); load(); }
  }, 1500);
})();
