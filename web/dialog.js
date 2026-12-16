// 由 launcher.mjs 注入（defer），在 reader.js 之前执行。
// 终端里的弹窗（/config、/model、/mcp、/permissions、/theme、/skills……）转成界面，不用去终端。
// 这些弹窗的画法都一样：一条横线（全屏模式是 ▔▔▔，普通模式是 ───）下面是标题（可能带几个标签页），然后是列表（❯ 指着当前项）或文字，最后一行是按键提示。
// parse 从终端屏幕读出这个结构；view 把它画出来，点一下就把对应的点击或按键发回终端。认不出的内容按原样（等宽字、带颜色）显示。
(function () {
  'use strict';
  var L = window.__cloudcliLocal;
  if (!L || !L.ui) { return; }
  var el = L.ui.el;

  var TOP = /^\s?(▔{16,}|─{16,})\s*$/;
  var RULE = /^\s*[─━═╌┄]{6,}\s*$/;
  var DRAWING = /[─━═╌┄│┃┌┐└┘├┤▀-▟■-◿⠀-⣿]/;
  var HINT = /^(.{1,24}?) to (.+)$/;
  var KEYS = {
    enter: '\r', esc: '\x1b', space: ' ', tab: '\t', 'shift+tab': '\x1b[Z', backspace: '\x7f', delete: '\x1b[3~',
    '↑': '\x1b[A', '↓': '\x1b[B', '→': '\x1b[C', '←': '\x1b[D', pgup: '\x1b[5~', pgdn: '\x1b[6~', home: '\x1b[H', end: '\x1b[F',
  };
  var SAVES = /^(save|apply|set|confirm)\b/;
  var KEY_NAMES = { enter: '回车', space: '空格', esc: 'Esc' };
  var TITLES = {
    settings: '设置', status: '状态', config: '配置', usage: '用量', stats: '统计', 'select model': '选择模型', effort: '思考强度', permissions: '权限规则',
    'recently blocked': '最近拦下的', allow: '允许', ask: '询问', deny: '禁止', 'auto mode': '自动模式', workspace: '工作区', 'mcp servers': 'MCP 服务', memory: '记忆',
    theme: '主题', plugins: '插件', discover: '发现', installed: '已安装', 'built-in': '内置', marketplaces: '市场', errors: '错误', hooks: 'Hooks', help: '帮助',
    general: '常用', commands: '命令', 'custom commands': '自定义命令', background: '后台任务', rewind: 'Rewind', skills: '技能', 'resume session': '恢复对话',
    'export conversation': '导出对话',
  };
  var VERBS = {
    close: '关闭', cancel: '取消', 'go back': '返回', back: '返回', save: '保存', select: '选择', view: '查看', confirm: '确定', continue: '继续', resume: '恢复', toggle: '切换',
    change: '更改', sort: '排序', adjust: '调整', preview: '预览', rename: '重命名', delete: '删除', open: '打开', edit: '编辑', add: '添加', remove: '移除', retry: '重试',
    'use this session only': '只用于这个对话', 'show all projects': '显示全部项目', 'only show current branch': '只看当前分支', 'disable': '关闭', 'return to list': '回到列表',
  };

  // 设置项的中文名；没有的显示原文。鼠标停在上面能看到原文
  var LABELS = {
    'auto-compact': '自动压缩上下文', 'auto-compact window': '上下文多满时压缩', 'idle compaction': '空闲时提前压缩', 'continue automatically at usage limit': '额度恢复后自动继续',
    'switch models when a message is flagged': '消息被标记时换模型', 'show tips': '显示小提示', 'reduce motion': '减少动画', 'thinking mode': '思考模式', 'session recap': '回来时总结对话',
    'rewind code (checkpoints)': '代码检查点（可退回）', 'dynamic workflows': '动态工作流', 'ultracode keyword trigger': 'ultracode 关键词触发', 'dynamic workflow size': '工作流规模',
    artifacts: 'Artifact', 'verbose output': '详细输出', 'terminal progress bar': '终端进度条', 'show turn duration': '显示每轮用时', 'time format': '时间格式', 'default permission mode': '默认权限模式',
    theme: '主题', notifications: '通知', 'output style': '输出风格', language: '语言', 'editor mode': '编辑模式', model: '模型', 'respect .gitignore in file picker': '选文件时忽略 .gitignore 里的',
    'auto-update channel': '自动更新渠道', 'show pr status footer': '底部显示 PR 状态', 'auto-connect to ide (external terminal)': '自动连接 IDE（外部终端）',
    // /rewind
    '(current)': '现在（不退回）', 'restore code and conversation': '代码和对话都退回', 'restore conversation': '只退回对话', 'restore code': '只退回代码',
    'summarize from here': '从这里往后压成摘要', 'summarize up to here': '到这里为止压成摘要', 'never mind': '算了',
    'no code changes': '没有改过代码', 'code changes unknown': '代码改没改过不清楚', '⚠ no code restore': '代码不能退回',
    'restore the code and/or conversation to the point before…': '选一条消息，退回到发它之前：', 'restore to the point before you sent this message:': '退回到发这条消息之前：',
    'restore the conversation to the point before you sent this message:': '把对话退回到发这条消息之前：', 'the conversation goes back to before this message.': '对话回到这条消息之前。',
    'the code will be unchanged.': '代码不会变。',
  };
  function name(text) { return LABELS[text.toLowerCase()] || text; }

  // ---------- 读屏幕 ----------
  function cellStyle(cell, theme) {
    function color(isDefault, isRgb, value) {
      if (isDefault) { return ''; }
      if (isRgb) { return '#' + value.toString(16).padStart(6, '0'); }
      if (value < 16) { return theme[['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'][value]] || ''; }
      if (value >= 232) { var grey = (8 + (value - 232) * 10).toString(16).padStart(2, '0'); return '#' + grey + grey + grey; }
      var n = value - 16;
      return '#' + [Math.floor(n / 36), Math.floor(n / 6) % 6, n % 6].map(function (level) { return (level ? 55 + level * 40 : 0).toString(16).padStart(2, '0'); }).join('');
    }
    var fg = color(cell.isFgDefault(), cell.isFgRGB(), cell.getFgColor());
    var bg = color(cell.isBgDefault(), cell.isBgRGB(), cell.getBgColor());
    var grey = /^#(..)(..)(..)$/.exec(fg);
    var spread = grey ? Math.max.apply(null, grey.slice(1).map(function (part) { return parseInt(part, 16); })) - Math.min.apply(null, grey.slice(1).map(function (part) { return parseInt(part, 16); })) : 99;
    var level = grey ? parseInt(grey[2], 16) : 0;
    return {
      bold: Boolean(cell.isBold()), inverse: Boolean(cell.isInverse()), bg: bg, fg: fg,
      muted: Boolean(cell.isDim()) || (spread <= 16 && level > 70 && level < 200), // 灰字：说明、数值
    };
  }

  function readRow(buffer, y, cols, theme) {
    var line = buffer.getLine(y);
    var cells = [];
    if (!line) { return { y: y - buffer.baseY, text: '', cells: cells }; }
    for (var x = 0; x < cols; x += 1) {
      var cell = line.getCell(x);
      if (!cell || cell.getWidth() === 0) { continue; }
      cells.push({ x: x, ch: cell.getChars() || ' ', wide: cell.getWidth() === 2, style: cellStyle(cell, theme) });
    }
    while (cells.length && cells[cells.length - 1].ch === ' ' && !cells[cells.length - 1].style.bg) { cells.pop(); }
    // 列表右边的滚动条
    if (cells.length && cells[cells.length - 1].x >= cols - 6 && /[↑↓┃│█▐]/.test(cells[cells.length - 1].ch)
      && cells.length > 3 && cells.slice(-4, -1).every(function (item) { return item.ch === ' '; })) {
      cells.pop();
      while (cells.length && cells[cells.length - 1].ch === ' ' && !cells[cells.length - 1].style.bg) { cells.pop(); }
    }
    return { y: y - buffer.baseY, text: cells.map(function (item) { return item.ch; }).join(''), cells: cells };
  }

  // 按两个以上的空格分成几段
  function pieces(row) {
    var list = [];
    var pattern = /\S+(?: \S+)*/g;
    var match;
    while ((match = pattern.exec(row.text))) {
      var cells = row.cells.filter(function (cell, index) { return index >= match.index && index < match.index + match[0].length && cell.ch !== ' '; });
      if (!cells.length) { cells = [row.cells[0]]; }
      list.push({
        text: match[0], x: cells[0].x,
        muted: cells.every(function (cell) { return cell.style.muted; }), bold: cells.every(function (cell) { return cell.style.bold; }),
        marked: cells.some(function (cell) { return cell.style.bg || cell.style.inverse; }),
      });
    }
    return list;
  }

  function indexAt(row) { return row.text.length - row.text.trimStart().length; }

  // “键 to 做什么”，前面得真是键名（“new task? /clear to save 144k tokens” 不是）
  function isHint(part) {
    var match = part.trim().match(HINT);
    return Boolean(match) && (/^type$/i.test(match[1]) || match[1].toLowerCase().split(/(?!^)\/(?!$)/).every(function (name) { return keyOf(name.trim(), false); }));
  }

  function parseHints(rows) {
    // 窄屏幕上提示会折成几行，可能折在一句中间。从最后一行往上接，直到每段都像“键 to 做什么”；
    // 上一行以 · 结尾的，说明提示是从更上面开始的。
    var text = '';
    var used = 0;
    var joined = '';
    for (var count = 1; count <= 4 && count < rows.length; count += 1) {
      var line = rows[rows.length - count].text.trim();
      if (!line || RULE.test(line) || line[0] === '❯') { break; }
      joined = line + ' ' + joined;
      var segments = joined.split(/\s+·\s*/).filter(function (part) { return part.trim(); });
      if (segments.length && segments.every(isHint) && (!used || /(·|\bto)$/.test(line))) { text = joined; used = count; }
    }
    var hints = text.split(/\s+·\s*/).map(function (part) { return part.trim().match(HINT); }).filter(Boolean).map(function (match) {
      var name = match[1].trim();
      return { name: name, verb: match[2].trim(), keys: name.toLowerCase().split(/(?!^)\/(?!$)/) };
    });
    return { hints: hints, rows: used };
  }

  function keyOf(name, app) {
    if (KEYS[name]) { return app && /[↑↓←→]/.test(name) ? KEYS[name].replace('[', 'O') : KEYS[name]; }
    var ctrl = /^ctrl\+([a-z])$/.exec(name);
    if (ctrl) { return String.fromCharCode(ctrl[1].charCodeAt(0) - 96); }
    return name.length === 1 ? name : null;
  }

  function parse(terminal) {
    var buffer = terminal && terminal.buffer && terminal.buffer.active;
    if (!buffer) { return null; }
    var theme = (terminal.options && terminal.options.theme) || {};
    var top = -1;
    for (var y = Math.min(buffer.baseY + terminal.rows, buffer.length) - 1; y >= buffer.baseY; y -= 1) {
      var line = buffer.getLine(y);
      var match = line && TOP.exec(line.translateToString(true));
      // ─── 也用来画别的：得是一整行，而且下面紧跟着缩进的文字（标题）
      if (match && (match[1][0] === '▔' || (match[1].length >= terminal.cols - 2 && /^ {1,4}\S/.test((buffer.getLine(y + 1) || buffer.getLine(y)).translateToString(true))))) { top = y; break; }
    }
    if (top < 0) { return null; }
    var rows = [];
    for (var at = top + 1; at < buffer.baseY + terminal.rows && at < buffer.length; at += 1) { rows.push(readRow(buffer, at, terminal.cols, theme)); }
    while (rows.length && !rows[rows.length - 1].text.trim()) { rows.pop(); }
    var footer = parseHints(rows);
    if (!footer.hints.length) { return null; } // 没有按键提示：不是开着的弹窗
    rows = rows.slice(0, rows.length - footer.rows);
    while (rows.length && !rows[0].text.trim()) { rows.shift(); }
    if (!rows.length) { return null; }

    var head = pieces(rows[0]);
    var panel = { title: head[0] ? head[0].text : '', tabs: [], blocks: [], hints: footer.hints, search: null, current: null, cols: terminal.cols };
    var tabs = head.slice(1);
    var headY = rows[0].y;
    rows = rows.slice(1);
    // 标签页放不下时折到紧挨着的下一行（说明文字和标题之间，有标签页时都隔着空行）
    while (panel.title && tabs.length && rows.length && rows[0].text.trim() && !/[❯⌕]/.test(rows[0].text)) {
      tabs = tabs.concat(pieces(rows[0]).map(function (tab) { return Object.assign(tab, { y: rows[0].y }); }));
      rows = rows.slice(1);
    }
    if (tabs.length >= 2 && tabs.some(function (tab) { return tab.marked; })) {
      panel.tabs = tabs.map(function (tab) { return { text: tab.text, x: tab.x, y: tab.y === undefined ? headY : tab.y, active: tab.marked }; });
    } else if (tabs.length) {
      panel.subtitle = tabs.map(function (item) { return item.text; }).join(' ');
    }

    // 当前项的 ❯ 在哪一列：它后面的文字那一列以及更靠右的，才可能是列表项
    var pointer = null;
    rows.forEach(function (row) {
      var index = indexAt(row);
      if (row.text[index] === '❯' && /\s/.test(row.text[index + 1] || '')) { pointer = pointer === null ? index : Math.min(pointer, index); }
    });

    var list = null;
    var plain = null;
    function endList() { list = null; }
    function addPlain(row) {
      endList();
      if (!plain) { plain = { type: 'text', rows: [] }; panel.blocks.push(plain); }
      plain.rows.push(row);
    }
    rows.forEach(function (row) {
      var text = row.text.trim();
      var index = indexAt(row);
      if (!text) { if (plain) { plain.rows.push(row); } return; }
      if (text[0] === '⌕') {
        var rest = text.slice(1).trim();
        var blank = pieces(row).slice(0, 1).some(function (piece) { return piece.muted; }) || row.cells.filter(function (cell) { return cell.ch !== ' ' && cell.ch !== '⌕'; }).every(function (cell) { return cell.style.muted; });
        blank = blank || !rest || /^(search|filter|type)\b.*(…|\.\.\.)$/i.test(rest);
        panel.search = { text: blank ? '' : rest, placeholder: blank ? rest : '', y: row.y, x: row.cells[index].x };
        plain = null;
        endList();
        return;
      }
      var more = /^([↑↓])\s+(\d+) more(?: (?:above|below))?$/.exec(text);
      if (more && pointer !== null) { plain = null; if (!list) { list = { type: 'list', items: [] }; panel.blocks.push(list); } list.items.push({ more: more[1], count: Number(more[2]), y: row.y }); return; }
      var isCurrent = row.text[index] === '❯' && index === pointer;
      if (pointer === null || RULE.test(row.text) || (!isCurrent && index < pointer + 2)) { addPlain(row); return; }
      plain = null;
      // 列表里的一行
      var body = { y: row.y, text: row.text, cells: row.cells };
      if (isCurrent) { body = { y: row.y, text: row.text.slice(0, index) + ' ' + row.text.slice(index + 1), cells: row.cells.map(function (cell, i) { return i === index ? { x: cell.x, ch: ' ', style: cell.style } : cell; }) }; }
      var parts = pieces(body);
      var check = '';
      var number = '';
      function shift(pattern) {
        var match = parts[0] && pattern.exec(parts[0].text);
        if (!match) { return ''; }
        if (match[0].length === parts[0].text.length && parts.length > 1) { parts.shift(); } else { parts[0] = Object.assign({}, parts[0], { text: parts[0].text.slice(match[0].length).trim(), x: parts[0].x + match[0].length }); }
        return match[1];
      }
      number = shift(/^(\d{1,2})[.)](?:\s+|$)/);
      check = shift(/^([✔✓✗✘◯○●◉☐☑☒▸▾])(?:\s+|$)/);
      if (!parts.length || !parts[0].text) { addPlain(row); return; }
      if (/\s[✔✓]$/.test(parts[0].text)) { check = '✔'; parts[0].text = parts[0].text.replace(/\s[✔✓]$/, ''); }
      if (!check && parts[1] && /^[✔✓]$/.test(parts[1].text)) { check = '✔'; parts.splice(1, 1); }
      if (!list) { list = { type: 'list', items: [] }; panel.blocks.push(list); }
      var last = list.items[list.items.length - 1];
      var selectable = isCurrent || number || check;
      // 窄屏幕上两列各自折行：落在右边那列的接回上一项的值，“(recommended)”这样的接回名字
      if (!selectable && last && last.valueX && (parts[0].x >= last.valueX - 1 || (parts[0].text[0] === '(' && parts[0].x === last.x))) {
        if (parts[0].x < last.valueX - 1) { last.label += ' ' + parts.shift().text; }
        if (parts.length) { last.value += ' ' + parts.map(function (piece) { return piece.text; }).join(' '); }
        return;
      }
      if (!selectable && parts.length === 1 && parts[0].muted) { // 整行灰字：上一项的说明；前面没有项就是小标题
        if (last && !last.more && !last.heading) { last.details.push(parts[0].text); } else { list.items.push({ heading: true, text: parts[0].text, y: row.y }); }
        return;
      }
      if (!selectable && parts.length === 1 && parts[0].bold) { list.items.push({ heading: true, text: parts[0].text, y: row.y }); return; }
      // 太长折到下一行的名字，接回上一项
      if (!selectable && parts.length === 1 && last && !last.more && !last.heading && parts[0].x > last.x && !last.details.length
        && (last.value || last.x + last.label.length > terminal.cols * 0.7)) { last.label += ' ' + parts[0].text; return; }
      var item = {
        label: parts[0].text, value: parts.slice(1).map(function (piece) { return piece.text; }).join('  '), check: check, details: [],
        current: isCurrent, y: row.y, x: parts[0].x, valueX: parts[1] ? parts[1].x : 0,
      };
      list.items.push(item);
      if (isCurrent) { panel.current = item; }
    });
    panel.blocks = panel.blocks.filter(function (block) {
      if (block.type !== 'text') { return block.items.length; }
      while (block.rows.length && !block.rows[block.rows.length - 1].text.trim()) { block.rows.pop(); }
      return block.rows.length;
    });
    return panel;
  }

  // 除了 ❯ 在哪，其他内容是不是一样
  function print(panel) {
    return JSON.stringify([panel.title, panel.tabs.map(function (tab) { return [tab.text, tab.active]; }), panel.search && panel.search.text, panel.blocks.map(function (block) {
      return block.type === 'text' ? block.rows.map(function (row) { return row.text; }) : block.items.map(function (item) { return [item.label || item.text, item.value, item.check, item.count]; });
    })]);
  }

  // ---------- 画 ----------
  function title(text) { return TITLES[text.toLowerCase()] || text; }

  function styled(row, from) {
    var out = [];
    var run = null;
    row.cells.forEach(function (cell, index) {
      if (index < from) { return; }
      var style = cell.style;
      var css = (style.inverse ? 'background:var(--lr-fg);color:var(--lr-card);' : (style.bg ? 'background:' + style.bg + ';' : '') + (style.fg && !style.muted ? 'color:' + style.fg + ';' : '')) + (style.bold ? 'font-weight:600;' : '');
      var cls = style.muted && !style.inverse ? 'lr-dlg-muted' : '';
      if (cell.wide) { out.push(el('span', { class: 'lr-dlg-wide ' + cls, style: css, text: cell.ch })); run = null; return; }
      if (!run || run.css !== css || run.cls !== cls) { run = { css: css, cls: cls, node: el('span', { class: cls, style: css || null }) }; run.node.textContent = ''; out.push(run.node); }
      run.node.textContent += cell.ch;
    });
    return out;
  }

  function textBlock(block, api) {
    var nodes = [];
    var mono = null;
    var pairs = null;
    block.rows.forEach(function (row) {
      var text = row.text.trim();
      var pair = /^([A-Za-z][^:]{0,32}):\s{2,}(\S.*)$/.exec(text);
      if (pair && !DRAWING.test(text)) {
        mono = null;
        if (!pairs) { pairs = el('div', { class: 'lr-dlg-pairs' }); nodes.push(pairs); }
        pairs.append(el('span', { class: 'lr-dlg-muted', text: pair[1] }), el('span', { text: pair[2] }));
        return;
      }
      pairs = null;
      // 写在正文里的按键提示也做成按钮：“◐ Medium effort  ←/→ to adjust”“tab to toggle”
      var adjust = /^(?:(.*\S)\s+)?(←\/→|tab|space) to (\w+)$/.exec(text);
      if (adjust) {
        var arrows = adjust[2] === '←/→' ? ['←', '→'] : [adjust[2]];
        mono = null;
        nodes.push(el('div', { class: 'lr-dlg-adjust' }, [el('span', { text: adjust[1] || '' }), el('span', { class: 'lr-dlg-pair' }, arrows.map(function (arrow) {
          return el('button', { type: 'button', class: 'lr-dlg-key', text: arrows.length > 1 ? arrow : VERBS[adjust[3]] || adjust[3], 'aria-label': (VERBS[adjust[3]] || adjust[3]) + arrow, onclick: function () { api.press([keyOf(arrow, api.app())]); } });
        }))]));
        return;
      }
      if (text && !DRAWING.test(text) && !/\S\s{3,}\S/.test(text)) {
        mono = null;
        nodes.push(el('div', { class: 'lr-dlg-line' }, name(text) === text ? styled(row, indexAt(row)) : [name(text)]));
        return;
      }
      if (!mono) { if (!text) { return; } mono = el('pre', { class: 'lr-dlg-mono' }); nodes.push(mono); }
      var from = Math.min(indexAt(row), 3);
      styled(row, from).forEach(function (node) { mono.appendChild(node); });
      mono.appendChild(document.createTextNode('\n'));
    });
    return el('div', { class: 'lr-dlg-text' }, nodes);
  }

  function itemNode(item, api) {
    if (item.heading) { return el('div', { class: 'lr-dlg-heading', text: item.text }); }
    if (item.more) {
      return el('button', { type: 'button', class: 'lr-dlg-more', text: (item.more === '↓' ? '下面' : '上面') + '还有 ' + item.count + ' 项', onclick: function () { api.page(item.more, item.count); } });
    }
    var toggle = /^(on|off)$/i.exec(item.value);
    var arrow = /\s*›$/.test(item.value);
    var value = item.value.replace(/\s*›$/, '');
    var long = value.length > 26;
    var details = (long ? [value] : []).concat(item.details);
    var on = /[✔✓●◉☑]/.test(item.check);
    return el('button', { type: 'button', class: 'lr-dlg-item' + (item.current ? ' lr-current' : ''), 'aria-current': item.current ? 'true' : null, onclick: function () { api.pick(item); } }, [
      item.check ? el('span', { class: 'lr-dlg-check' + (on ? ' on' : ''), text: item.check }) : null,
      el('span', { class: 'lr-dlg-main' }, [
        el('span', { class: 'lr-dlg-label', title: name(item.label) === item.label ? null : item.label, text: name(item.label) }),
        details.length ? el('span', { class: 'lr-dlg-detail', text: details.map(name).join('\n') }) : null,
      ]),
      toggle ? el('span', { class: 'lr-dlg-toggle' + (toggle[1].toLowerCase() === 'on' ? ' on' : ''), 'aria-label': toggle[1] === 'on' ? '开' : '关' }, [el('span')])
        : value && !long ? el('span', { class: 'lr-dlg-value', text: value }) : null,
      arrow ? el('span', { class: 'lr-dlg-arrow', text: '›' }) : null,
    ]);
  }

  function hintButtons(panel, api) {
    var hasList = panel.blocks.some(function (block) { return block.type === 'list'; });
    var buttons = [];
    panel.hints.forEach(function (hint) {
      var verb = hint.verb;
      if (/^navigate|^switch tabs|^scroll/.test(verb) && (hasList || panel.tabs.length)) { return; } // 直接点就行
      if (verb === 'switch' && panel.tabs.length) { return; }
      if (verb === 'search') { return; }
      var isEsc = hint.keys.indexOf('esc') >= 0;
      var keys = hint.keys.map(function (name) { return { name: name, code: keyOf(name, api.app()) }; }).filter(function (item) { return item.code; });
      if (!keys.length) { return; }
      if (keys.length > 1) { // ←/→ 这样的一对
        buttons.push(el('span', { class: 'lr-dlg-pair' }, [el('span', { class: 'lr-dlg-muted', text: VERBS[verb] || verb })].concat(keys.map(function (item) {
          return el('button', { type: 'button', class: 'lr-dlg-key', text: item.name, onclick: function () { api.press([item.code]); } });
        }))));
        return;
      }
      buttons.push(el('button', {
        type: 'button', class: 'lr-dlg-btn' + (hint.keys[0] === 'enter' ? ' primary' : '') + (isEsc ? ' lr-dlg-esc' : ''), title: '和在终端里按 ' + hint.name + ' 一样',
        onclick: function () { api.press([keys[0].code]); },
      }, [el('span', { text: VERBS[verb] || verb }), el('kbd', { text: KEY_NAMES[hint.keys[0]] || hint.name })]));
    });
    return buttons;
  }

  var ESCAPES = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Enter: 'enter', Escape: 'esc', Tab: 'tab', Backspace: 'backspace', Delete: 'delete', PageUp: 'pgup', PageDown: 'pgdn', Home: 'home', End: 'end' };

  /**
   * options：terminal() 现在的终端；write(text) 把按键发给它；refresh() 重新读屏幕；toTerminal()。
   * 返回 { node, show(panel) }。
   */
  L.createDialog = function (options) {
    var node = el('div', { class: 'lr-dlg', tabindex: '-1', role: 'dialog' });
    var shown = null;
    var busy = false;
    var typing = Promise.resolve(); // 搜索框里打的字按顺序发
    var chosen = null; // 最后确认的是哪一项（弹窗关掉后用得到，见 reader.js 的 settleRewind）
    var searching = null; // 搜索框里打过的字，用来算要补发哪些按键

    function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
    function app() { var terminal = options.terminal(); return Boolean(terminal && terminal.modes && terminal.modes.applicationCursorKeysMode); }
    function read() { return parse(options.terminal()); }

    function press(codes) {
      var last = codes[codes.length - 1];
      var items = shown ? shown.blocks.reduce(function (all, block) { return all.concat(block.items || []); }, []) : [];
      if (last === '\r') { chosen = shown && shown.current ? shown.current.label : null; } else if (/^\d$/.test(last) && items[last - 1]) { chosen = items[last - 1].label; }
      codes.forEach(function (code, index) { setTimeout(function () { options.write(code); }, index * 35); });
      [60, 160, 350, 700, 1300].forEach(function (ms) { setTimeout(options.refresh, codes.length * 35 + ms); });
    }

    function click(x, y) {
      var terminal = options.terminal();
      if (!terminal || !terminal.modes || terminal.modes.mouseTrackingMode === 'none') { return false; }
      var at = (x + 2) + ';' + (y + 1);
      options.write('\x1b[<35;' + at + 'M');
      options.write('\x1b[<0;' + at + 'M');
      options.write('\x1b[<0;' + at + 'm');
      return true;
    }

    // 等屏幕变成想要的样子，最多等 ms
    async function until(check, ms) {
      for (var waited = 0; waited < ms; waited += 40) {
        await wait(40);
        var panel = read();
        if (check(panel)) { return panel; }
      }
      return read();
    }

    // 用方向键走到某一项：一步一步走，每步看 ❯ 到了哪里（小标题会被跳过，不能按行数算）
    async function walk(item) {
      var stuck = 0; // 焦点还在标签页或搜索框上时，前一两下只是把焦点移进列表，❯ 不动
      for (var step = 0; step < 60; step += 1) {
        var now = read();
        if (!now || !now.current || now.current.label === item.label) { return now; }
        var target = now.blocks.reduce(function (found, block) { return found || (block.items || []).find(function (other) { return other.label === item.label; }); }, null);
        if (!target) { return now; }
        var before = now.current.label;
        options.write(keyOf(target.y > now.current.y ? '↓' : '↑', app()));
        var next = await until(function (panel) { return !panel || !panel.current || panel.current.label !== before; }, 400);
        if (!next || !next.current) { return next; }
        stuck = next.current.label === before ? stuck + 1 : 0;
        if (stuck > 2) { return next; }
      }
      return read();
    }

    // 点一项：先选中；这一项是“打开、开关”这类的直接执行，是“保存”这类的只选中，再按下面的按钮确认
    async function pick(item) {
      if (busy) { return; }
      busy = true;
      chosen = item.label;
      try {
        var start = read();
        if (!start) { return; }
        var same = print(start);
        function changed(panel) { return !panel || print(panel) !== same; }
        var now = start;
        if (!item.current) {
          // 回车是“保存”的（/model）：鼠标点一下会直接存成默认，所以只用方向键选中，由你再按保存或“只用于这个对话”
          var saves = start.hints.some(function (hint) { return hint.keys.indexOf('enter') >= 0 && SAVES.test(hint.verb); });
          if (!saves && click(item.x, item.y)) { now = await until(function (panel) { return changed(panel) || (panel.current && panel.current.label === item.label); }, 500); }
          options.refresh();
          if (now && !changed(now) && now.current && now.current.label !== item.label) { now = await walk(item); }
          if (!now || changed(now)) { return; }
          now = await until(changed, 160); // 点一下就已经执行了的，等它反应过来
          if (!now || changed(now)) { return; }
        }
        if (!now.current || now.current.label !== item.label) { return; }
        function acts(panel) { return !panel || panel.hints.some(function (hint) { return hint.keys.indexOf('space') >= 0 || hint.keys.indexOf('enter') >= 0; }); }
        if (!acts(now)) { // 焦点不在列表里：按一下 ↓ 进去，走过头了再走回来
          options.write(keyOf('↓', app()));
          now = await until(function (panel) { return acts(panel) || (panel.current && panel.current.label !== item.label); }, 500);
          if (now && now.current && now.current.label !== item.label) { now = await walk(item); }
          if (!now || !now.current || now.current.label !== item.label) { return; }
        }
        var toggle = now.hints.find(function (hint) { return hint.keys.indexOf('space') >= 0 && /^(toggle|change)/.test(hint.verb); });
        var enter = now.hints.find(function (hint) { return hint.keys.indexOf('enter') >= 0; });
        if (toggle) { options.write(' '); } else if (enter && !SAVES.test(enter.verb)) { options.write('\r'); } else { return; }
        await until(changed, 900);
      } finally {
        busy = false;
        options.refresh();
        [300, 900].forEach(function (ms) { setTimeout(options.refresh, ms); });
      }
    }

    function type(input, panel) {
      var value = input.value;
      var before = searching || '';
      var same = 0;
      while (same < before.length && same < value.length && before[same] === value[same]) { same += 1; }
      var change = '\x7f'.repeat(before.length - same) + value.slice(same);
      // 第一个字之前先让焦点进搜索框：在列表里按 /，在标签页那一行时按 ↓
      typing = typing.then(async function () {
        var now = before ? null : read();
        if (now && now.hints.some(function (hint) { return hint.name === '/' && hint.verb === 'search'; })) { options.write('/'); await wait(90); }
        else if (now && now.search && now.hints.some(function (hint) { return /^switch/.test(hint.verb) && hint.keys.indexOf('→') >= 0; })) {
          options.write(keyOf('↓', app()));
          await wait(120);
        }
        if (change) { options.write(change); }
      });
      searching = value;
      [150, 400, 900].forEach(function (ms) { setTimeout(options.refresh, ms); });
    }

    function show(panel) {
      var fresh = !shown || shown.title !== panel.title;
      if (shown && print(shown) !== print(panel)) { chosen = null; }
      shown = panel;
      node.setAttribute('aria-label', title(panel.title));
      var api = { press: press, pick: pick, app: app, page: function (arrow, count) { press(Array.from({ length: Math.min(count, 12) }, function () { return keyOf(arrow, app()); })); } };
      var active = document.activeElement;
      var inside = node.contains(active) || active === node;
      var old = node.querySelector('.lr-dlg-search');
      var keep = old && active === old ? old : null;
      var scroll = node.querySelector('.lr-dlg-body');
      var top = scroll && !fresh ? scroll.scrollTop : 0;
      var search = keep;
      if (!keep) { searching = panel.search ? panel.search.text : null; } // 没在打字：以终端里的为准
      if (panel.search && !search) {
        search = el('input', { type: 'search', class: 'lr-dlg-search', placeholder: '搜索', 'aria-label': '搜索', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
        search.value = searching || panel.search.text || '';
        search.addEventListener('input', function () { type(search, shown); });
        search.addEventListener('keydown', function (event) {
          event.stopPropagation();
          if (event.isComposing) { return; }
          if (event.key === 'Escape' || event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter') { event.preventDefault(); node.focus(); press([keyOf(ESCAPES[event.key], app())]); }
        });
      }
      var body = el('div', { class: 'lr-dlg-body' }, panel.blocks.map(function (block) {
        return block.type === 'text' ? textBlock(block, api) : el('div', { class: 'lr-dlg-list' }, block.items.map(function (item) { return itemNode(item, api); }));
      }));
      var head = el('div', { class: 'lr-dlg-head' }, [
        el('span', { class: 'lr-dlg-title', title: panel.title, text: title(panel.title) }), panel.subtitle ? el('span', { class: 'lr-dlg-muted', text: panel.subtitle }) : null,
        el('span', { class: 'lr-space' }),
        el('button', { type: 'button', class: 'lr-dlg-term', text: '去终端', onclick: options.toTerminal }),
      ]);
      var tabs = panel.tabs.length ? el('div', { class: 'lr-dlg-tabs', role: 'tablist' }, panel.tabs.map(function (tab) {
        return el('button', { type: 'button', role: 'tab', class: tab.active ? 'active' : '', 'aria-selected': tab.active ? 'true' : 'false', title: tab.text, text: title(tab.text), onclick: function () { switchTab(tab); } });
      })) : null;
      var foot = el('div', { class: 'lr-dlg-foot' }, hintButtons(panel, api));
      if (keep) { // 正在搜索框里打字：它留在原处，只换别的
        Array.prototype.slice.call(node.children).forEach(function (child) { if (child !== keep) { child.remove(); } });
        node.prepend.apply(node, [head, tabs].filter(Boolean));
        node.append(body, foot);
      } else {
        node.replaceChildren.apply(node, [head, tabs, panel.search ? search : null, body, foot].filter(Boolean));
      }
      body.scrollTop = top;
      var current = body.querySelector('.lr-dlg-item.lr-current');
      if (current) {
        if (current.offsetTop < body.scrollTop) { body.scrollTop = current.offsetTop - 8; }
        if (current.offsetTop + current.offsetHeight > body.scrollTop + body.clientHeight) { body.scrollTop = current.offsetTop + current.offsetHeight - body.clientHeight + 8; }
      }
      if (inside && !keep) { node.focus({ preventScroll: true }); } // 点过的按钮被换掉了，键盘还归弹窗
      return fresh;
    }

    async function switchTab(tab) {
      if (tab.active) { return; }
      var name = tab.text;
      function there(panel) { return !panel || panel.tabs.some(function (other) { return other.text === name && other.active; }); }
      if (click(tab.x, tab.y)) { await until(there, 500); }
      options.refresh();
      // 点击不管用（普通模式没有鼠标）：按左右键；没反应说明焦点在下面的列表里，先按 ↑ 回到标签页那一行
      for (var step = 0; step < 70; step += 1) {
        var now = read();
        if (there(now)) { break; }
        var from = now.tabs.findIndex(function (other) { return other.active; });
        var to = now.tabs.findIndex(function (other) { return other.text === name; });
        if (to < 0) { break; }
        var ready = step === 0 || now.hints.some(function (hint) { return /^switch/.test(hint.verb) && hint.keys.indexOf('→') >= 0; });
        options.write(keyOf(!ready ? '↑' : to > from ? '→' : '←', app()));
        var before = JSON.stringify([now.hints, from, now.current && now.current.label]);
        await until(function (panel) { return !panel || JSON.stringify([panel.hints, panel.tabs.findIndex(function (other) { return other.active; }), panel.current && panel.current.label]) !== before; }, 250);
      }
      options.refresh();
      setTimeout(options.refresh, 700);
    }

    // 电脑上：焦点在弹窗里时按键直接归它，和在终端里一样
    node.addEventListener('keydown', function (event) {
      if (event.metaKey || event.altKey || event.isComposing) { return; }
      var code = null;
      if (event.ctrlKey) { code = /^[a-z]$/.test(event.key) && event.key !== 'c' ? keyOf('ctrl+' + event.key, false) : null; }
      else if (ESCAPES[event.key]) { code = keyOf(event.key === 'Tab' && event.shiftKey ? 'shift+tab' : ESCAPES[event.key], app()); }
      else if (event.key.length === 1) { code = event.key; }
      if (!code) { return; }
      event.preventDefault();
      event.stopPropagation();
      press([code]);
    });

    return { node: node, show: show, hidden: function () { shown = null; searching = null; chosen = null; }, choice: function () { return chosen; } };
  };
  L.parseDialog = parse;
  L.printDialog = function (panel) { return print(panel) + (panel.current ? panel.current.label : '') + JSON.stringify(panel.hints) + JSON.stringify(panel.blocks.map(function (block) { return block.rows ? block.rows.map(function (row) { return row.cells.map(function (cell) { return cell.style.fg + cell.style.bg; }).join(''); }).join('') : block.items.map(function (item) { return (item.details || []).join() + item.y; }); })); };

  var style = document.createElement('style');
  style.textContent = [
    '#local-reader .lr-waiting.lr-dialog { flex-direction: column; align-items: stretch; padding: 0; gap: 0; overflow: hidden; max-height: min(620px, 66vh); border-color: var(--lr-line); box-shadow: 0 10px 34px rgb(0 0 0 / .18); }',
    '#local-reader .lr-dlg { display: flex; flex-direction: column; min-height: 0; outline: none; }',
    '#local-reader .lr-dlg-head { display: flex; align-items: center; gap: 10px; padding: 13px 16px 9px; }',
    '#local-reader .lr-dlg-title { font-weight: 600; font-size: 15.5px; }',
    '#local-reader .lr-dlg-muted { color: var(--lr-muted); }',
    '#local-reader .lr-dlg-term { border: 0; background: none; color: var(--lr-muted); font: inherit; font-size: 12.5px; cursor: pointer; padding: 4px; }',
    '#local-reader .lr-dlg-term:hover { color: var(--lr-fg); }',
    '#local-reader .lr-dlg-tabs { display: flex; gap: 2px; margin: 0 14px 10px; padding: 3px; border-radius: 10px; background: var(--lr-code); overflow-x: auto; scrollbar-width: none; flex: none; }',
    '#local-reader .lr-dlg-tabs button { flex: 1 0 auto; border: 0; border-radius: 8px; padding: 6px 12px; background: transparent; color: var(--lr-muted); font: inherit; font-size: 13px; white-space: nowrap; cursor: pointer; }',
    '#local-reader .lr-dlg-tabs button.active { background: var(--lr-card); color: var(--lr-fg); box-shadow: 0 1px 3px rgb(0 0 0 / .14); }',
    '#local-reader .lr-dlg-search { flex: none; margin: 0 14px 10px; padding: 8px 12px; border: 1px solid var(--lr-line); border-radius: 10px; background: var(--lr-bg); color: var(--lr-fg); font: inherit; font-size: 14px; outline: none; }',
    '#local-reader .lr-dlg-search:focus { border-color: var(--lr-accent); }',
    '#local-reader .lr-dlg-body { position: relative; flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 10px 8px; }',
    '#local-reader .lr-dlg-list { display: flex; flex-direction: column; gap: 1px; padding-bottom: 6px; }',
    '#local-reader .lr-dlg-item { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 36px; padding: 7px 10px; border: 0; border-radius: 9px; background: transparent; color: var(--lr-fg); font: inherit; font-size: 14px; text-align: left; cursor: pointer; }',
    '#local-reader .lr-dlg-item:hover { background: color-mix(in srgb, var(--lr-line) 50%, transparent); }',
    '#local-reader .lr-dlg-item.lr-current { background: color-mix(in srgb, var(--lr-accent) 15%, transparent); }',
    '#local-reader .lr-dlg-check { flex: none; width: 1.1em; text-align: center; color: var(--lr-muted); }',
    '#local-reader .lr-dlg-check.on { color: var(--lr-accent); }',
    '#local-reader .lr-dlg-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; overflow-wrap: anywhere; }',
    '#local-reader .lr-dlg-detail { color: var(--lr-muted); font-size: 12.5px; white-space: pre-line; }',
    '#local-reader .lr-dlg-value { flex: none; max-width: 50%; color: var(--lr-muted); font-size: 13px; text-align: right; overflow-wrap: anywhere; }',
    '#local-reader .lr-dlg-arrow { flex: none; color: var(--lr-muted); }',
    '#local-reader .lr-dlg-toggle { flex: none; width: 34px; height: 20px; padding: 2px; border-radius: 10px; background: var(--lr-line); transition: background .15s; }',
    '#local-reader .lr-dlg-toggle span { display: block; width: 16px; height: 16px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgb(0 0 0 / .3); transition: transform .15s; }',
    '#local-reader .lr-dlg-toggle.on { background: var(--lr-accent); }',
    '#local-reader .lr-dlg-toggle.on span { transform: translateX(14px); }',
    '#local-reader .lr-dlg-heading { padding: 10px 10px 4px; color: var(--lr-muted); font-size: 12px; font-weight: 600; }',
    '#local-reader .lr-dlg-more { align-self: flex-start; border: 0; background: none; padding: 7px 10px; color: var(--lr-link); font: inherit; font-size: 13px; cursor: pointer; }',
    '#local-reader .lr-dlg-text { padding: 2px 8px 10px; font-size: 13.5px; line-height: 1.55; }',
    '#local-reader .lr-dlg-line { overflow-wrap: anywhere; }',
    '#local-reader .lr-dlg-mono { margin: 4px 0; overflow-x: auto; font: 12.5px/1.45 Menlo, ui-monospace, monospace; white-space: pre; }',
    '#local-reader .lr-dlg-adjust { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 4px 2px; }',
    '#local-reader .lr-dlg-wide { display: inline-block; width: 2ch; }',
    '#local-reader .lr-dlg-pairs { display: grid; grid-template-columns: max-content 1fr; gap: 5px 18px; margin: 4px 0; overflow-wrap: anywhere; }',
    '#local-reader .lr-dlg-foot { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 14px; border-top: 1px solid var(--lr-line); }',
    '#local-reader .lr-dlg-esc { margin-left: auto; order: 9; }',
    '#local-reader .lr-dlg-btn { display: inline-flex; align-items: center; gap: 7px; border: 1px solid var(--lr-line); border-radius: 9px; padding: 6px 12px; background: transparent; color: var(--lr-fg); font: inherit; font-size: 13px; cursor: pointer; }',
    '#local-reader .lr-dlg-btn:hover, #local-reader .lr-dlg-key:hover { border-color: var(--lr-accent); }',
    '#local-reader .lr-dlg-btn.primary { background: var(--lr-accent); border-color: var(--lr-accent); color: var(--lr-accent-fg); }',
    '#local-reader .lr-dlg-btn kbd { font: 11px/1 ui-monospace, Menlo, monospace; opacity: .6; }',
    '#local-reader .lr-dlg-pair { display: inline-flex; align-items: center; gap: 5px; font-size: 13px; }',
    '#local-reader .lr-dlg-key { min-width: 34px; height: 32px; padding: 0 10px; border: 1px solid var(--lr-line); border-radius: 9px; background: transparent; color: var(--lr-fg); font: inherit; cursor: pointer; }',
    // 手机：和选项菜单一样从底部弹出，行高按手指来
    '#local-reader:not(.lr-desk) .lr-waiting.lr-dialog { position: absolute; left: 0; right: 0; bottom: 0; z-index: 5; margin: 0; max-height: 86%; border-width: 1px 0 0; border-radius: 20px 20px 0 0; background: var(--lr-card); animation: lr-sheet-up .22s ease-out; }',
    '#local-reader:not(.lr-desk) .lr-dlg-item { min-height: 50px; padding: 11px 12px; font-size: 15.5px; }',
    '#local-reader:not(.lr-desk) .lr-dlg-btn { padding: 11px 16px; font-size: 15px; }',
    '#local-reader:not(.lr-desk) .lr-dlg-btn kbd { display: none; }',
    '#local-reader:not(.lr-desk) .lr-dlg-key { min-width: 46px; height: 44px; }',
    '#local-reader:not(.lr-desk) .lr-dlg-tabs button { padding: 9px 14px; font-size: 14px; }',
    '#local-reader:not(.lr-desk) .lr-dlg-search { padding: 11px 14px; font-size: 16px; }',
    '#local-reader:not(.lr-desk) .lr-dlg-term { padding: 8px; font-size: 14px; }',
    '#local-reader:not(.lr-desk) .lr-dlg-foot { padding-bottom: max(12px, env(safe-area-inset-bottom)); }',
  ].join('\n');
  document.head.appendChild(style);
})();
