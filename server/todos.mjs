// 每个会话的待办：你随时加、调顺序，Claude 按顺序取着做；能一起做的由它自己挑出来，合成一批，只出一个版本。
//
// - 网页（todos.js）增删、排序；Claude 用 MCP 工具 list_todos / add_todo / next_todo / finish_todo。
// - 交给它的是排在最前面的一件，后面附上其余的（outline）。它用 next_todo 的 ids 说明这次一起做哪几件，正在做的可以有好几件。
// - 一批接一批靠 Claude Code 的 Stop 钩子：launcher 启动 Claude 时挂上（见 session-tool.mjs 的 launchFlags），Claude 每做完一轮
//   来问一次（stop），有等着的就不让它停，交给它。它在问你问题、还有后台任务在跑、正做着的没说做完时，不塞新的。
// - 按会话 ID 存在 ~/.hub-ui/todos.json。/clear 换了会话 ID，待办跟着标签走（follow）。
import fs from 'node:fs';
import path from 'node:path';

const MAX_TEXT = 20_000;
const MAX_OPEN = 200;
const KEEP_DONE = 50;
const KEEP_LISTS = 300;
const KEEP_HOLDERS = 500;
const OUTLINE_ITEMS = 30; // 附在后面给 Claude 挑的，最多列几件、每件多少字
const OUTLINE_TEXT = 400;

export const TODO_MARK = /^\s*(?:Stop hook feedback:\s*)?［待办 #(\d+)］/;

const clean = (value) => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '').trim() : '');
// 最后一句是问句：在等你回答，先别塞下一件
const asking = (text) => /[?？][\s*_`"'”’）)】]*$/.test(String(text || '').trim());

export function createTodos({ file }) {
  let data = { lists: {}, holders: {} };
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved && typeof saved.lists === 'object' && typeof saved.holders === 'object') {
      data = saved;
    }
  } catch {
    // 第一次用
  }

  function save() {
    for (const [key, keep] of [['lists', KEEP_LISTS], ['holders', KEEP_HOLDERS]]) {
      const ids = Object.keys(data[key]);
      if (ids.length > keep) {
        ids.sort((a, b) => (data[key][b].at || 0) - (data[key][a].at || 0)).slice(keep).forEach((id) => { delete data[key][id]; });
      }
    }
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(temp, file);
  }

  const listOf = (sessionId) => data.lists[sessionId] ?? { auto: true, next: 1, items: [] };

  function change(sessionId, fn) {
    const list = listOf(sessionId);
    const result = fn(list);
    if (result?.error) {
      return result;
    }
    const done = list.items.filter((item) => item.state === 'done').sort((a, b) => b.doneAt - a.doneAt).slice(KEEP_DONE);
    list.items = list.items.filter((item) => !done.includes(item));
    list.at = Date.now();
    data.lists[sessionId] = list;
    save();
    return result ?? {};
  }

  const find = (list, id) => list.items.find((item) => item.id === Number(id));
  const waiting = (list) => list.items.filter((item) => item.state === 'waiting');
  const doing = (list) => list.items.filter((item) => item.state === 'doing');
  const marks = (items) => items.map((item) => `#${item.id}`).join('、');

  /** 这个托管进程现在是哪个会话。换了会话 ID（/clear）而新的还没有待办：把原来的搬过去。 */
  function follow(holder, sessionId) {
    if (!holder || !sessionId) {
      return;
    }
    const entry = data.holders[holder] ?? (data.holders[holder] = {});
    if (entry.session === sessionId) {
      return;
    }
    const old = entry.session;
    entry.session = sessionId;
    entry.at = Date.now();
    if (old && data.lists[old]?.items.some((item) => item.state !== 'done') && !data.lists[sessionId]?.items.length) {
      data.lists[sessionId] = data.lists[old];
      delete data.lists[old];
    }
    save();
  }

  /** 启动时挂上了 Stop 钩子的。更新之前就开着的 Claude 没有，做完一件不会自动接着做。 */
  function hooked(holder) {
    data.holders[holder] = { ...data.holders[holder], hook: true, at: Date.now() };
    save();
  }

  function view(sessionId, holder) {
    const list = sessionId ? listOf(sessionId) : { auto: true, items: [] };
    return { auto: list.auto, hook: Boolean(data.holders[holder]?.hook), items: list.items };
  }

  function add(sessionId, { text, by = 'user', first = false }) {
    const value = clean(text);
    if (!value || value.length > MAX_TEXT) {
      return { error: value ? '这一条太长了' : '写点什么再加' };
    }
    return change(sessionId, (list) => {
      if (waiting(list).length >= MAX_OPEN) {
        return { error: '待办太多了，先做掉一些' };
      }
      const item = { id: list.next, text: value, by, state: 'waiting', at: Date.now() };
      list.next += 1;
      if (first) { list.items.unshift(item); } else { list.items.push(item); }
      return { id: item.id };
    });
  }

  // 还等着的，缩成一行一件，够它看出哪些能一起做
  function outline(list) {
    const items = waiting(list);
    const lines = items.slice(0, OUTLINE_ITEMS).map((item) => {
      const text = item.text.replace(/\s+/g, ' ');
      return `#${item.id} ${text.length > OUTLINE_TEXT ? `${text.slice(0, OUTLINE_TEXT)}…（没写全，用 list_todos 看）` : text}`;
    });
    if (items.length > lines.length) { lines.push(`……还有 ${items.length - lines.length} 件，用 list_todos 看`); }
    return lines.join('\n');
  }

  function prompt(list, item, plain) {
    if (plain) { return `［待办 #${item.id}］${item.text}`; } // 没挂钩子的老会话：可能连 finish_todo 都没有，由网页看着它做完
    const others = waiting(list);
    const rest = others.length ? `后面还排着 ${others.length} 件：\n${outline(list)}\n\n`
      + '先看一遍再动手，由你决定这次做哪几件：改的是同一个东西、要出同一个版本的，合在一起做，只构建、打包、发布、重启一次；互不相干的分开做，没有理由就按这个顺序。'
      + `要一起做几件，或者该先做别的，就调用 next_todo，把这次要做的编号全写进 ids（${`#${item.id}`} 也做就写上，没写的放回去等着）。` : '';
    return `［待办 #${item.id}］${item.text}\n\n（${item.by === 'claude' ? '这是你自己记下的待办' : '这是用户排的待办'}。${rest}`
      + '用户随时会加新的：打包、发布或重启之前再用 list_todos 看一眼，能赶上这一版的就一起带上。'
      + `每做完一件调用一次 finish_todo（这一件是 id ${item.id}）；这次的都做完了，再一起告诉用户结果然后结束这一轮，剩下的会自动给你。要用户拿主意就直接问，先不用 finish_todo。）`;
  }

  /** Claude 自己挑：这次做 ids 这几件。正在做、但没写进来的放回去等着（位置不变）。 */
  function pick(sessionId, ids) {
    return change(sessionId, (list) => {
      const wanted = [...new Set(ids.map(Number))];
      const items = wanted.map((id) => find(list, id)).filter((item) => item && item.state !== 'done');
      if (!items.length) {
        return { error: 'None of these numbers is an open to-do. See list_todos.' };
      }
      for (const item of doing(list)) {
        if (!items.includes(item)) { item.state = 'waiting'; delete item.startedAt; }
        delete item.nudged;
      }
      for (const item of items) { item.state = 'doing'; item.startedAt ??= Date.now(); }
      const gone = wanted.filter((id) => !items.some((item) => item.id === id));
      return {
        text: `这次做：\n\n${items.map((item) => `［待办 #${item.id}］${item.text}`).join('\n\n')}\n\n`
          + (gone.length ? `（${gone.map((id) => `#${id}`).join('、')} 已经做完或被用户删掉了，没算进来。）\n` : '')
          + '（做成一批：只构建、打包、发布一次，之前再用 list_todos 看看有没有能一起带上的。每做完一件调用一次 finish_todo，都做完了再一起告诉用户。）',
      };
    });
  }

  /** 取一件开始做：指定 id，或者排在最前面的。正做着一件时还是那一件；fresh（网页来取）就不给，免得和 Stop 钩子各发一遍。 */
  function take(sessionId, id, fresh = false, plain = false) {
    return change(sessionId, (list) => {
      if (fresh && doing(list).length) {
        return { error: '已经在做一件了' };
      }
      const item = doing(list)[0] ?? (id ? waiting(list).find((other) => other.id === Number(id)) : waiting(list)[0]);
      if (!item) {
        return { error: '没有等着做的待办' };
      }
      item.state = 'doing';
      item.startedAt ??= Date.now();
      delete item.nudged;
      return { prompt: prompt(list, item, plain), id: item.id };
    });
  }

  function update(sessionId, { action, id, text, before, auto, result }) {
    return change(sessionId, (list) => {
      if (action === 'auto') {
        list.auto = auto === true;
        return {};
      }
      const item = find(list, id);
      if (!item) {
        return { error: '这一件已经不在了' };
      }
      if (action === 'edit') {
        const value = clean(text);
        if (!value || value.length > MAX_TEXT) { return { error: '内容不能空着' }; }
        item.text = value;
      } else if (action === 'move') { // 放到 before 前面；没有 before 就放到最后
        if (Number(before) === item.id) { return {}; }
        list.items = list.items.filter((other) => other !== item);
        const at = list.items.findIndex((other) => other.id === Number(before));
        list.items.splice(at < 0 ? list.items.length : at, 0, item);
      } else if (action === 'first' || action === 'reopen') { // 提到最前；做完的、正在做的放回来等着
        item.state = 'waiting';
        for (const key of ['doneAt', 'startedAt', 'result', 'nudged']) { delete item[key]; }
        list.items = [item, ...list.items.filter((other) => other !== item)];
      } else if (action === 'done') {
        item.state = 'done';
        item.doneAt = Date.now();
        if (clean(result)) { item.result = clean(result).slice(0, 500); }
      } else if (action === 'remove') {
        list.items = list.items.filter((other) => other !== item);
      } else {
        return { error: '不认识的操作' };
      }
      return {};
    });
  }

  /** Stop 钩子：Claude 要停下来了。返回给 Claude Code 的 JSON，{} 是让它停。 */
  function stop(sessionId, input) {
    const list = data.lists[sessionId];
    if (!list || asking(input.last_assistant_message) || input.background_tasks?.length) {
      return {};
    }
    const now = doing(list);
    if (now.length) {
      // 没说做完就要停：问一次。stop_hook_active 为 false 是你又说了话以后的新一轮，可以再问一次
      if (!list.auto || (now.every((item) => item.nudged) && input.stop_hook_active)) {
        return {};
      }
      change(sessionId, () => { for (const item of now) { item.nudged = true; } });
      return { decision: 'block', reason: `［待办 #${now[0].id}］${now.length > 1 ? `${marks(now)} 这 ${now.length} 件` : '这一件'}还标着正在做。做完了就调用 finish_todo（${now.length > 1 ? '一件一次' : `id ${now[0].id}`}）；还没做完就接着做；在等用户或者等别的事情，就直接结束这一轮，不用再解释。` };
    }
    if (!list.auto || !waiting(list).length) {
      return {};
    }
    const next = take(sessionId);
    return next.prompt ? { decision: 'block', reason: next.prompt } : {};
  }

  // ---------- 给 Claude 的工具 ----------
  const json = (value) => ({ text: JSON.stringify(value, null, 1) });
  const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
  const session = (caller, fn) => (caller.sessionId ? fn(caller.sessionId) : { error: 'This conversation has no session ID yet.' });
  const tools = [
    {
      allowed: true,
      definition: {
        name: 'list_todos', title: 'List the to-do list',
        description: 'The to-do list of this session, kept by the user in the web UI and ordered by priority: what is in progress, what is waiting, and what was finished recently. '
          + 'The user keeps adding to it while you work, so look again before you build, package, publish or restart something: what belongs in the same version should go into it.',
        inputSchema: schema({}),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      call: (caller) => session(caller, (id) => {
        const list = listOf(id);
        const short = (item) => ({ id: item.id, text: item.text, added_by: item.by });
        return json({
          in_progress: doing(list).map(short), waiting: waiting(list).map(short),
          done: list.items.filter((item) => item.state === 'done').sort((a, b) => b.doneAt - a.doneAt).slice(0, 10).map((item) => ({ ...short(item), result: item.result })),
        });
      }),
    },
    {
      allowed: true,
      definition: {
        name: 'add_todo', title: 'Add a to-do',
        description: 'Put something on the to-do list of this session, at the end. Use it when the user sends a new request while you are busy with another one and wants it done afterwards, '
          + 'or for a follow-up they asked you not to forget. The user sees it and can edit, reorder or delete it.',
        inputSchema: schema({ text: { type: 'string', description: 'The request in the user\'s words and language, self-contained, with file paths if there are any.' } }, ['text']),
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      call: (caller, args) => session(caller, (id) => {
        const added = add(id, { text: args.text, by: 'claude' });
        return added.error ? added : { text: `Added as #${added.id}. It will be handed to you when it is its turn.` };
      }),
    },
    {
      allowed: true,
      definition: {
        name: 'next_todo', title: 'Take to-dos',
        description: 'Choose which to-dos you are working on now. Pass ids with every item of this batch, including one you are already on; they are marked as in progress, and an item in progress that you leave out goes back to waiting. '
          + 'Put items together when they change the same thing or ship in the same version, so that it is built, packaged and released once; keep unrelated work separate. Without ids it takes the first waiting item. '
          + 'After that the rest is handed to you automatically when you end your turn.',
        inputSchema: schema({ ids: { type: 'array', items: { type: 'integer' }, maxItems: MAX_OPEN, description: 'Numbers of all the to-dos to work on now, as in #3.' } }),
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      call: (caller, args) => session(caller, (id) => {
        const ids = (Array.isArray(args?.ids) ? args.ids : String(args?.ids ?? '').match(/\d+/g) ?? []).map(Number); // 更新前开的会话不知道 ids 是数组，发来的是文字“[5, 6]”
        if (ids.length) { return pick(id, ids); }
        const next = take(id);
        return next.error ? { text: 'Nothing is waiting on the list.' } : { text: next.prompt };
      }),
    },
    {
      allowed: true,
      definition: {
        name: 'finish_todo', title: 'Finish a to-do',
        description: 'Mark a to-do as done once it is really finished; call it once per item. When everything you took is done, tell the user the result and end your turn; what is left is handed to you automatically. Do not call it when you are waiting for the user.',
        inputSchema: schema({
          id: { type: 'integer', description: 'Number of the to-do, as in ［待办 #3］.' },
          result: { type: 'string', description: 'One short sentence on the outcome, in the user\'s language.' },
        }, ['id']),
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      call: (caller, args) => session(caller, (id) => {
        const outcome = update(id, { action: 'done', id: args.id, result: args.result });
        if (outcome.error) { return { error: 'There is no to-do with this number.' }; }
        const list = listOf(id);
        return { text: doing(list).length ? `Done. Still in progress: ${marks(doing(list))}.` : `Done. ${waiting(list).length} waiting. Now tell the user the result and end your turn.` };
      }),
    },
  ];

  return { tools, follow, hooked, view, add, take, update, stop };
}
