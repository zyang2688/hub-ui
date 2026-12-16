// 由 launcher.mjs 注入（defer），在 reader.js 之前执行。
// 输入框里打 / 时的补全：命令清单由 Claude Code 给（/__local/commands，见 claude-info.mjs），
// 只在终端界面里有的几条（/resume、/permissions 这些）清单里没有，在 TERMINAL_ONLY 里补上。
// ↑↓ 选，Tab 补全，回车运行，Esc 收起；命令后面的可选值（/effort high、/model opus）也能补。
(function () {
  'use strict';
  var L = window.__cloudcliLocal;
  if (!L || !L.ui) { return; }
  var ui = L.ui;
  var el = ui.el;

  // 中文说明；没有的用 Claude Code 给的原文
  var ZH = {
    clear: '清空上下文，开始新对话（旧的还能恢复）', compact: '把前面的对话压缩成摘要，腾出上下文', model: '切换模型', effort: '调整思考强度',
    usage: '看套餐用量', context: '看上下文被什么占着', resume: '恢复以前的对话', rewind: '把代码或对话退回到之前', config: '设置',
    mcp: '管理 MCP 服务', skills: '查看和开关技能', permissions: '管理权限规则', memory: '编辑 CLAUDE.md 和记忆', help: '帮助和全部命令',
    status: '版本、账号、模型等状态', tasks: '这个对话的后台任务', hooks: '查看 hooks', plugin: '管理插件', theme: '换主题', export: '导出这个对话',
    init: '为项目生成 CLAUDE.md', goal: '定一个目标，达到之前一直做下去', loop: '按间隔重复执行', schedule: '创建和管理云端定时任务', fast: '开关快速模式',
    'code-review': '审查当前改动或某个 PR', 'security-review': '对当前分支的改动做安全审查', simplify: '整理改过的代码，不改变行为', verify: '实际跑一遍，看改动是否有效',
    run: '启动项目看改动效果', debug: '打开调试日志排查问题', batch: '规划大改动，拆给多个后台智能体', doctor: '检查安装和设置，修复问题', rename: '给这个对话改名',
    branch: '从这里分出一个对话', fork: '复制对话到后台继续，这里接着聊', btw: '插一个小问题，不打断正在做的事', copy: '复制上一条回复', plan: '进入计划模式或查看计划',
    'add-dir': '再加一个工作目录', cd: '换工作目录', diff: '看还没提交的改动', background: '把这个对话放到后台', login: '登录 Anthropic 账号', logout: '退出登录',
    exit: '退出 Claude', restart: '重启 Claude Code，保留对话', 'output-style': '切换输出风格', autocompact: '设置上下文多满时自动压缩', focus: '专注视图：只看提问、摘要和回复',
    recap: '一句话总结这个对话', insights: '生成使用情况分析报告', advisor: '关键时刻让更强的模型给意见', 'deep-research': '多来源深入调研', color: '给这个对话换输入框颜色',
    'reload-skills': '重新读取技能', 'reload-plugins': '让插件改动生效', 'update-config': '改设置：hooks、权限、环境变量', 'list-agents': '列出能发消息的智能体和会话',
    feedback: '给 Anthropic 提反馈', bug: '报告问题', changelog: '更新日志', keybindings: '快捷键设置', statusline: '设置状态栏', ide: 'IDE 集成', chrome: 'Chrome 扩展设置',
    'remote-control': '从手机或网页控制这个对话', artifacts: '浏览发布过的 Artifact', workflows: '查看工作流', subtask: '派一个带完整上下文的子智能体', sandbox: '沙盒设置',
    'usage-credits': '额外用量额度', upgrade: '升级套餐', 'skill-doctor': '找出没用上却占上下文的技能', 'fewer-permission-prompts': '按你的使用习惯预先放行安全命令',
    'privacy-settings': '隐私设置', import: '从别的 AI 编程工具导入配置', 'team-onboarding': '生成给队友的上手指南', teleport: '把云端对话拿到这里继续', dataviz: '图表和看板设计指南',
  };
  var TERMINAL_ONLY = ['resume', 'rewind', 'permissions', 'memory', 'hooks', 'skills', 'plugin', 'theme', 'help', 'status', 'tasks', 'export', 'copy', 'plan', 'branch', 'fork',
    'btw', 'add-dir', 'cd', 'diff', 'background', 'subtask', 'login', 'logout', 'exit', 'restart', 'feedback', 'bug', 'changelog', 'keybindings', 'statusline', 'ide', 'chrome',
    'remote-control', 'artifacts', 'workflows', 'sandbox', 'upgrade', 'privacy-settings', 'teleport'];
  var HINTS = { 'add-dir': '<目录>', cd: '<目录>', btw: '<问题>', branch: '[名字]', copy: '[第几条]' };
  // 没打字时先列常用的
  var COMMON = ['clear', 'compact', 'resume', 'model', 'effort', 'usage', 'context', 'rewind', 'config', 'mcp', 'skills', 'permissions', 'memory', 'code-review', 'init'];
  // 回车不直接运行、先补全到输入框里的：会结束或退出这个对话
  var CAREFUL = { exit: true, logout: true, clear: true, restart: true, background: true };

  var cache = new Map(); // 项目 ID -> { at, commands, models, loading }

  function load(projectId, done) {
    var entry = cache.get(projectId) || { at: 0, commands: null, models: [], loading: false };
    cache.set(projectId, entry);
    if (entry.loading || (entry.commands && Date.now() - entry.at < 5 * 60000)) { return entry; }
    entry.loading = true;
    ui.api('/__local/commands?projectId=' + encodeURIComponent(projectId)).then(function (result) {
      if (result.ok && result.body && Array.isArray(result.body.commands)) {
        entry.commands = merge(result.body.commands);
        entry.models = result.body.models || [];
      }
      entry.at = Date.now();
    }, function () { entry.at = Date.now(); }).finally(function () { entry.loading = false; done(); });
    return entry;
  }

  function merge(list) {
    var names = {};
    list.forEach(function (item) { names[item.name] = true; item.aliases.forEach(function (alias) { names[alias] = true; }); });
    return list.concat(TERMINAL_ONLY.filter(function (name) { return !names[name]; }).map(function (name) {
      return { name: name, description: '', hint: HINTS[name] || '', builtin: true, aliases: name === 'resume' ? ['continue'] : [] };
    }));
  }

  function describe(command) { return (command.builtin && ZH[command.name]) || command.description; }

  // 越靠前越像；不沾边返回 -1
  function score(command, query) {
    var name = command.name.toLowerCase();
    if (!query) { var at = COMMON.indexOf(name); return at >= 0 ? at : command.builtin ? 200 : 100; }
    if (name === query) { return 0; }
    if (name.startsWith(query)) { return 1; }
    if (command.aliases.some(function (alias) { return alias.toLowerCase().startsWith(query); })) { return 2; }
    if (name.split(/[:_.-]/).some(function (part) { return part.startsWith(query); })) { return 3; }
    if (name.indexOf(query) >= 0) { return 4; }
    return query.length >= 2 && (describe(command) + ' ' + command.description).toLowerCase().indexOf(query) >= 0 ? 5 : -1;
  }

  // “[low|medium|high]” 这样的参数说明：可选值列出来
  function choices(command, entry) {
    if (command.name === 'model') { return entry.models.map(function (model) { return { value: model.value, description: model.name + (model.description ? ' · ' + model.description : '') }; }); }
    var match = /^[[<](.*\|.*)[\]>]/.exec(command.hint.replace(/(.)\s*\[[^\]]*\]/g, '$1')); // 里面再套的 [on|off] 不算
    return match ? match[1].split('|').map(function (value) { return value.trim().split(' ')[0]; }).filter(function (value) { return /^[\w.-]+$/.test(value); })
      .map(function (value) { return { value: value, description: '' }; }) : [];
  }

  /** input：输入框；run()：发送输入框里的内容；changed()：改了输入框之后。返回 { box, update, key, close }。 */
  L.createSlash = function (options) {
    var input = options.input;
    var box = el('div', { class: 'lr-slash-menu', role: 'listbox', hidden: true });
    var items = [];
    var at = -1;
    var closedFor = null; // 按 Esc 收起之后，内容没变就不再弹出来

    function close() { box.hidden = true; items = []; at = -1; }

    function fill(item, run) {
      input.value = item.fill;
      input.setSelectionRange(input.value.length, input.value.length);
      options.changed();
      if (run) { close(); options.run(); return; }
      input.focus();
      update();
    }

    function update() {
      var value = input.value;
      var project = ui.currentProject();
      if (value[0] !== '/' || value.indexOf('\n') >= 0 || !project) { closedFor = null; close(); return; }
      if (closedFor === value) { return; }
      closedFor = null;
      var entry = load(project.projectId, function () { if (document.activeElement === input) { update(); } });
      var first = /^\/(\S*)$/.exec(value);
      var second = /^\/(\S+)\s+(\S*)$/.exec(value);
      var note = '';
      items = [];
      at = -1;
      if (!entry.commands) {
        if (first && first[1].indexOf('/') < 0 && entry.loading) { box.replaceChildren(el('div', { class: 'lr-slash-note', text: '正在读取命令…' })); box.hidden = false; } else { close(); }
        return;
      }
      if (first) {
        var query = first[1].toLowerCase();
        items = entry.commands.map(function (command, index) { return { command: command, score: score(command, query), index: index }; })
          .filter(function (item) { return item.score >= 0; })
          .sort(function (a, b) { return a.score - b.score || a.command.name.length * (query ? 1 : 0) - b.command.name.length * (query ? 1 : 0) || a.index - b.index; })
          .slice(0, 60).map(function (item) {
            var command = item.command;
            var exact = command.name.toLowerCase() === query;
            return {
              label: '/' + command.name, hint: command.hint.length > 18 ? command.hint.slice(0, 17) + '…' : command.hint, description: describe(command), title: command.description,
              tag: command.builtin ? '' : '技能', fill: '/' + command.name + (command.hint && !exact ? ' ' : ''),
              run: exact || (!command.hint && !CAREFUL[command.name]),
            };
          });
        at = items.length ? 0 : -1;
      } else {
        var name = (second || /^\/(\S+)/.exec(value) || [])[1];
        var command = entry.commands.find(function (item) { return item.name === name || item.aliases.indexOf(name) >= 0; });
        if (command && second) {
          var part = second[2].toLowerCase();
          items = choices(command, entry).filter(function (choice) { return choice.value.toLowerCase().startsWith(part) && choice.value.toLowerCase() !== part; })
            .map(function (choice) { return { label: choice.value, description: choice.description, fill: '/' + name + ' ' + choice.value, run: true }; });
          at = part && items.length ? 0 : -1; // 还没打字时回车照原样运行（/model 会弹出选择）
        }
        if (command && command.hint) { note = '用法：/' + command.name + ' ' + command.hint; }
      }
      if (!items.length && !note) { close(); return; }
      draw(note);
    }

    function draw(note) {
      box.replaceChildren.apply(box, items.map(function (item, index) {
        return el('button', {
          type: 'button', class: 'lr-slash-item' + (index === at ? ' active' : ''), role: 'option', tabindex: '-1', 'aria-selected': index === at ? 'true' : 'false', title: item.title || '',
          onpointerdown: function (event) { event.preventDefault(); }, // 焦点（手机上的键盘）留在输入框
          onclick: function () { fill(item, false); },
        }, [
          el('span', { class: 'lr-slash-name' }, [el('span', { text: item.label }), item.hint ? el('span', { class: 'lr-slash-hint', text: ' ' + item.hint }) : null]),
          el('span', { class: 'lr-slash-desc', text: item.description || '' }),
          item.tag ? el('span', { class: 'lr-slash-tag', text: item.tag }) : null,
        ]);
      }).concat(note ? [el('div', { class: 'lr-slash-note', text: note })] : []));
      box.hidden = false;
      reveal();
    }

    function reveal() {
      var node = box.children[at];
      if (!node) { return; }
      if (node.offsetTop < box.scrollTop) { box.scrollTop = node.offsetTop - 6; }
      if (node.offsetTop + node.offsetHeight > box.scrollTop + box.clientHeight) { box.scrollTop = node.offsetTop + node.offsetHeight - box.clientHeight + 6; }
    }

    /** 输入框里的按键；用掉了返回 true。 */
    function key(event) {
      if (box.hidden || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) { return false; }
      if (event.key === 'Escape') { closedFor = input.value; close(); return true; }
      if (!items.length) { return false; }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        at = event.key === 'ArrowDown' ? (at + 1) % items.length : at <= 0 ? items.length - 1 : at - 1;
        Array.prototype.forEach.call(box.querySelectorAll('.lr-slash-item'), function (node, index) {
          node.classList.toggle('active', index === at);
          node.setAttribute('aria-selected', index === at ? 'true' : 'false');
        });
        reveal();
        return true;
      }
      if (event.key === 'Tab' && !event.shiftKey) { fill(items[Math.max(0, at)], false); return true; }
      if (event.key === 'Enter' && !event.shiftKey && at >= 0 && !options.touch()) { fill(items[at], items[at].run); return true; }
      return false;
    }

    return { box: box, update: update, key: key, close: close };
  };

  var style = document.createElement('style');
  style.textContent = [
    '#local-reader .lr-slash-menu { position: relative; margin-bottom: 8px; padding: 6px; max-height: min(340px, 42vh); overflow-y: auto; overscroll-behavior: contain; border: 1px solid var(--lr-line);',
    '  border-radius: 14px; background: var(--lr-card); box-shadow: 0 8px 28px rgb(0 0 0 / .16); }',
    '#local-reader .lr-slash-menu[hidden] { display: none; }',
    '#local-reader .lr-slash-item { display: flex; align-items: baseline; gap: 12px; width: 100%; padding: 7px 10px; border: 0; border-radius: 9px; background: transparent; color: var(--lr-fg); font: inherit; font-size: 14px; text-align: left; cursor: pointer; }',
    '#local-reader .lr-slash-item:hover { background: color-mix(in srgb, var(--lr-line) 55%, transparent); }',
    '#local-reader .lr-slash-item.active { background: color-mix(in srgb, var(--lr-accent) 18%, transparent); }',
    '#local-reader .lr-slash-name { flex: none; width: 250px; max-width: 52%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }',
    '#local-reader .lr-slash-hint { color: var(--lr-muted); }',
    '#local-reader .lr-slash-desc { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--lr-muted); font-size: 13px; }',
    '#local-reader .lr-slash-tag { flex: none; color: var(--lr-muted); font-size: 11.5px; }',
    '#local-reader .lr-slash-note { padding: 6px 10px; color: var(--lr-muted); font-size: 12.5px; overflow-wrap: anywhere; }',
    '#local-reader:not(.lr-desk) .lr-slash-item { flex-direction: column; align-items: stretch; gap: 1px; padding: 9px 12px; font-size: 15px; }',
    '#local-reader:not(.lr-desk) .lr-slash-name { width: auto; max-width: none; font-size: 14.5px; }',
    '#local-reader:not(.lr-desk) .lr-slash-tag { display: none; }',
  ].join('\n');
  document.head.appendChild(style);
})();
