// 给标签里的 Claude 用的界面工具，和 open_session 在同一个 MCP 服务里（见 session-tool.mjs）。
//
// 预先放行（allowed）的只有不读内容、也不会替你执行东西的：看工作区里有什么、在你的网页上打开文件或面板、把命令填进一个新终端
// （不按回车）、查用量。会读到别的对话、终端内容的，和改配置的，走 Claude Code 平常的权限确认。
//
// 要网页做的事放进队列，网页轮询标签时带走（/__local/tabs 的 requests）。只有正看着那个会话的网页会执行，执行前先领取，
// 所以电脑和手机同时开着也只做一次；十分钟没人看就作废。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { plain } from './transcript.mjs';

const KEEP_MS = 10 * 60 * 1000;
const MAX_WAITING = 5;
const MAX_COMMAND = 2000;
const MAX_OUTPUT = 60_000;

const json = (value) => ({ text: JSON.stringify(value, null, 1) });
const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const time = (at) => (at ? new Date(at).toISOString() : null);

/** 终端原始输出变成文字：去掉颜色和控制序列，\r 重画的行只留最后的样子，退格删掉前一个字。 */
export function screenText(raw) {
  return plain(raw).replace(/\x1b[()][A-Z0-9]|\x1b[=>78cDEHMNOZ]/g, '').replace(/\r+\n/g, '\n').split('\n').map((line) => {
    let cells = [];
    let at = 0;
    for (const char of line) {
      if (char === '\r') { at = 0; } else if (char === '\b') { at = Math.max(0, at - 1); } else if (char >= ' ' || char === '\t') { cells[at] = char; at += 1; }
    }
    return cells.join('').trimEnd();
  }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * deps：sessions() 正在运行的会话 [{ key, projectPath, sessionId, status, name }]；terminals(projectPath) 侧边栏的终端 [{ id, text }]；
 * search（search.mjs）；remotes（remote-files.mjs）；usage()。
 */
export function createUiTools({ sessions, terminals, search, remotes, usage }) {
  const requests = new Map(); // id -> { id, key, action, at }

  function prune() {
    for (const [id, request] of requests) {
      if (Date.now() - request.at > KEEP_MS) { requests.delete(id); }
    }
  }

  function ask(caller, action) {
    prune();
    if ([...requests.values()].filter((item) => item.key === caller.key).length >= MAX_WAITING) {
      return { error: 'Several earlier requests are still waiting for the user to look at this session. Do not retry now.' };
    }
    const id = crypto.randomBytes(8).toString('hex');
    requests.set(id, { id, key: caller.key, action, at: Date.now() });
    return null;
  }

  const SHOWN = 'It appears as soon as the user is looking at this session in the web UI (it expires after 10 minutes).';

  const tools = [
    {
      allowed: true,
      definition: {
        name: 'get_workspace',
        title: 'See the workspace',
        description: 'What is open in the web UI: the running Claude sessions (name for SendMessage, project, status), and for this project the '
          + 'terminals in the side panel and the remote (SSH) folders shown next to the local files.',
        inputSchema: schema({}),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      call: (caller) => json({
        project: caller.projectPath,
        sessions: sessions().map((item) => ({
          name: item.name, session_id: item.sessionId, project: item.projectPath, status: item.status, ...(item.key === caller.key ? { this_session: true } : {}),
        })),
        terminals: terminals(caller.projectPath).map((item) => item.id),
        remote_folders: remotes.remotesOf(caller.projectPath).map(({ host, path: folder }) => ({ host, path: folder })),
      }),
    },
    {
      allowed: true,
      definition: {
        name: 'show_in_ui',
        title: 'Show something in the web UI',
        description: 'Open something on the user\'s screen: a file of this project in the editor (rendered Markdown, images and PDFs are previewed), '
          + 'the background tasks, the side terminal, the file list, the plan usage, or the global search with a query filled in. '
          + `Use it when the user should look at something, for example a file you just finished. ${SHOWN}`,
        inputSchema: schema({
          view: { type: 'string', enum: ['file', 'tasks', 'terminal', 'files', 'usage', 'search'] },
          path: { type: 'string', description: 'For view "file": absolute path, or relative to the project folder.' },
          query: { type: 'string', description: 'For view "search": what to search for.' },
        }, ['view']),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      call(caller, args) {
        const action = { view: args.view };
        if (args.view === 'file') {
          // 只开项目里的普通文件，用自带的编辑器显示，不会交给别的应用打开
          let file;
          let root;
          try {
            root = fs.realpathSync(caller.projectPath);
            file = fs.realpathSync(path.resolve(caller.projectPath, String(args.path || '')));
          } catch {
            return { error: 'No such file.' };
          }
          if (!file.startsWith(`${root}${path.sep}`) || !fs.statSync(file).isFile()) {
            return { error: 'Only files inside this project can be shown.' };
          }
          action.path = path.join(caller.projectPath, path.relative(root, file));
        } else if (args.view === 'search') {
          action.query = String(args.query || '').slice(0, 200);
        }
        return ask(caller, action) ?? { text: `Sent to the web UI. ${SHOWN}` };
      },
    },
    {
      allowed: true,
      definition: {
        name: 'suggest_command',
        title: 'Put a command in the user\'s terminal',
        description: 'Open a new terminal in the side panel with a command typed in but NOT run; the user reads it and presses Enter. '
          + 'For commands the user has to run: interactive logins, sudo, something that needs their password or a decision. '
          + `Run everything else yourself with Bash. One line only. ${SHOWN}`,
        inputSchema: schema({ command: { type: 'string', description: 'A single line.' } }, ['command']),
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      call(caller, args) {
        const command = String(args.command || '').trim();
        if (!command || command.length > MAX_COMMAND || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(command)) {
          return { error: `command must be one line of at most ${MAX_COMMAND} characters, without control characters.` };
        }
        return ask(caller, { view: 'command', command }) ?? { text: `The command will be typed into a new terminal without running it. ${SHOWN} Use read_terminal to see the result after the user has run it.` };
      },
    },
    {
      allowed: true,
      definition: {
        name: 'get_usage',
        title: 'Plan usage',
        description: 'How much of the user\'s Claude plan limits is used (5-hour window, week) and when each resets. Useful before starting large work.',
        inputSchema: schema({}),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async call() {
        const data = await usage();
        return data.available
          ? json({ plan: data.plan, limits: data.limits.map((limit) => ({ kind: limit.kind ?? limit.key, model: limit.model ?? undefined, percent_used: limit.percent, resets_at: limit.resetsAt })) })
          : { text: 'This login has no plan limits (for example an API key).' };
      },
    },
    {
      definition: {
        name: 'read_terminal',
        title: 'Read a side panel terminal',
        description: 'Recent output of a terminal the user has open in the side panel of this project (local or SSH). Terminal ids come from get_workspace.',
        inputSchema: schema({
          terminal: { type: 'string', description: 'Terminal id. Default: the one opened last.' },
          lines: { type: 'integer', minimum: 1, maximum: 1000, description: 'How many lines from the end. Default 100.' },
        }),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      call(caller, args) {
        const open = terminals(caller.projectPath);
        const found = args.terminal ? open.find((item) => item.id === args.terminal) : open.at(-1);
        if (!found) {
          return { error: open.length ? `No such terminal. Open: ${open.map((item) => item.id).join(', ')}` : 'No terminal is open in the side panel of this project.' };
        }
        const text = screenText(found.text()).split('\n').slice(-Math.min(Number(args.lines) || 100, 1000)).join('\n');
        return { text: `[${found.id}]\n${text.slice(-MAX_OUTPUT) || '(no output yet)'}` };
      },
    },
    {
      definition: {
        name: 'search_history',
        title: 'Search past conversations and memory',
        description: 'Full-text search over every Claude Code conversation on this computer (what was said, tool calls and their output, subagents) and all memory files. '
          + 'Fast: the text is indexed. Words separated by spaces must all appear in the same entry; "quotes" keep words together. '
          + 'Use it when the user refers to something from another conversation, or to see how something was solved before. Read around a hit with read_history.',
        inputSchema: schema({
          query: { type: 'string' },
          scope: { type: 'string', enum: ['all', 'chat', 'memory', 'tools'], description: 'chat: what was said. tools: tool calls and output. Default all.' },
          this_project: { type: 'boolean', description: 'Only this project. Default false.' },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many conversations. Default 12.' },
        }, ['query']),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async call(caller, args) {
        const found = await search.search({
          query: String(args.query || '').slice(0, 500), scope: args.scope ?? 'all', project: args.this_project ? caller.projectPath : null, limit: Math.min(Number(args.limit) || 12, 50),
        });
        return json({
          results: found.groups.map((group) => ({
            title: group.title, ...(group.type === 'memory' ? { memory_file: group.path } : { session_id: group.session, project: group.cwd }),
            matches: group.count, hits: group.hits.map((hit) => ({ id: hit.id, kind: hit.kind, ...(hit.agent ? { subagent: hit.agent } : {}), at: time(hit.at), text: hit.text })),
          })),
          titles: found.titles.map((item) => ({ title: item.title, session_id: item.session, project: item.cwd })),
          more: found.more, ...(search.progress().state === 'idle' ? {} : { note: 'The index is being updated; newest entries may be missing.' }),
        });
      },
    },
    {
      definition: {
        name: 'read_history',
        title: 'Read around a search hit',
        description: 'The entries before and after a hit from search_history, in the same conversation. To go further, call again with the first or last id returned.',
        inputSchema: schema({
          id: { type: 'integer', description: 'id of a hit.' },
          before: { type: 'integer', minimum: 0, maximum: 60, description: 'Default 8.' },
          after: { type: 'integer', minimum: 0, maximum: 60, description: 'Default 8.' },
        }, ['id']),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async call(caller, args) {
        const count = (value) => Math.max(0, Math.min(60, Number.isInteger(value) ? value : 8));
        const found = Number.isInteger(args.id) ? await search.around({ id: args.id, before: count(args.before), after: count(args.after), max: 3000 }) : null;
        if (!found) {
          return { error: 'No such entry. Search again: ids change when a file is rewritten.' };
        }
        return json({
          title: found.title, project: found.cwd, session_id: found.session, file: found.path,
          entries: found.items.map((item) => ({ id: item.id, kind: item.kind, ...(item.label ? { label: item.label } : {}), at: time(item.at), text: item.text })),
          more_before: found.hasBefore, more_after: found.hasAfter,
        });
      },
    },
    {
      definition: {
        name: 'add_remote_folder',
        title: 'Add a remote folder to the file list',
        description: 'Show a folder of a server in the web UI\'s file list, under the local files. Uses the user\'s ssh configuration and keys; it fails if a password is needed.',
        inputSchema: schema({ host: { type: 'string', description: 'Alias from ~/.ssh/config or user@host.' }, path: { type: 'string', description: 'Folder on the server.' } }, ['host', 'path']),
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      },
      async call(caller, args) {
        try {
          const added = await remotes.addRemote(caller.projectPath, args.host, String(args.path || ''));
          return { text: `Added ${added?.host ?? args.host}:${added?.path ?? args.path}. The user sees it in the file list after a refresh.` };
        } catch (error) {
          return { error: error.message };
        }
      },
    },
  ];

  return {
    tools,
    /** 给网页：等着执行的请求。 */
    waiting() {
      prune();
      return [...requests.values()].map(({ id, key, action }) => ({ id, key, action }));
    },
    /** 网页领取一个去执行；已经被领走或过期返回 false。 */
    take(id) {
      prune();
      return requests.delete(id);
    },
  };
}
