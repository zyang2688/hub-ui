// 让标签里的 Claude 能提议开新会话（open_session 工具）。
//
// launcher 启动每个 Claude 时给它挂一个本机 MCP 服务（/__local/mcp，见 launchFlags）。Claude 调用工具只是交来一个
// 提议：标题和第一条消息。网页弹出来给用户看，用户点了“打开”才真正启动，所以工具本身不能启动任何东西。
// 新会话在提议者的项目文件夹里、以默认权限启动，不继承提议者的 Bypass。
//
// 令牌：每个托管进程（标签里的 Claude）一个，是它的 ID 加 HMAC，launcher 重启后照样有效，也认得出是谁提议的。
// 令牌写在启动参数里，这台 Mac 上同一用户的进程看得到；拿到它也只能交提议，用户不点就没有作用。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ID_PATTERN } from './holder-files.mjs';

const SERVER = 'cloudcli';
const TOOL = 'open_session';
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_TITLE = 60;
const MAX_PROMPT = 20000;
const MAX_PER_SESSION = 3;
const MAX_PENDING = 20;
const KEEP_MS = 24 * 60 * 60 * 1000;
const APPROVED_MS = 60 * 1000;
export const MAX_BODY = 256 * 1024;

const shq = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;

const INSTRUCTIONS = `This session runs in a web UI that shows the sessions of one project side by side. \
Use ${TOOL} to propose a new, independent Claude session in the same project when you come across work that deserves its own \
conversation: a separate bug or follow-up outside the current task, or a sizeable part that can go on in parallel. \
Do it on your own initiative when it fits; you do not have to be asked. Do not use it for quick lookups or for steps of the \
current task (do those here or with a subagent), and do not propose the same thing twice. \
The user sees the proposal in the web UI and decides; nothing starts until they accept, so carry on with your own work.

The other tools reach the rest of the web UI: show_in_ui puts a file or panel on the user's screen, suggest_command types a command \
into a terminal for the user to run, read_terminal reads their side terminals, search_history and read_history search every past \
conversation and memory file. When a message contains ［引用会话「…」…］ the user is pointing at another session: if it is running, talk to it \
with SendMessage using the name given there; otherwise look it up by its session ID (search_history, or its transcript file).

The user keeps a to-do list for this session in the web UI. Items reach you as ［待办 #N］…, with the rest of the list below it. Read the whole \
list first and choose what to do now: items that change the same thing or ship in the same version go together, built and released once (say which with \
next_todo and its ids); unrelated ones stay separate. Look at list_todos again before you package, publish or restart something. Call finish_todo for each \
item that is really done, tell the user the result of the batch and end your turn; the rest follows by itself. When the user sends something new in the middle of an \
item, use your judgement: answer quick questions at once, and put a separate piece of work on the list with add_todo unless they want it now.`;

const TOOL_DEFINITION = {
  name: TOOL,
  title: 'Propose a new session',
  description: 'Propose a new, independent Claude session in this project. The user reviews the title and the full prompt in the web UI '
    + 'and starts it with one click, or dismisses it. The new session does not see this conversation. '
    + 'Returns at once, without waiting for the decision.',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: `Short name of the session, in the user's language, at most ${MAX_TITLE} characters. Also its name for SendMessage.` },
      prompt: {
        type: 'string',
        description: 'First message of the new session, in the user\'s language. Self-contained: goal, background, relevant file paths, '
          + 'what is already known, and what must not be touched (for example files this session is editing).',
      },
    },
    required: ['title', 'prompt'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

// 去掉控制字符：标题会当作启动参数和界面文字，提示词会显示给用户审阅，不能有看不见的内容。
const cleanTitle = (value) => (typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').replace(/^[\s-]+/, '').trim() : '');
const cleanPrompt = (value) => (typeof value === 'string'
  ? value.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '').replace(/[​-‏‪-‮⁠-⁩﻿\u{e0000}-\u{e007f}]/gu, '').trim()
  : '');

function loadSecret(file) {
  try {
    const secret = fs.readFileSync(file, 'utf8').trim();
    if (/^[a-f0-9]{64}$/.test(secret)) {
      return secret;
    }
  } catch {
    // 第一次用
  }
  const secret = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${secret}\n`, { mode: 0o600 });
  return secret;
}

// extraTools：别的界面工具（见 ui-tools.mjs）：[{ allowed, definition, call(caller, args) -> { text } 或 { error } }]。
/** callerOf(托管进程 ID)：正在运行的提议者 { key, projectPath, name }；已经结束的返回 null。 */
// stopUrl：Claude 每做完一轮来问的地址（待办，见 todos.mjs）；onLaunch(托管进程 ID)：带着它启动了一个。
export function createSessionTool({ secretFile, url, stopUrl = null, onLaunch = null, callerOf, extraTools = [] }) {
  const preAllowed = [TOOL, ...extraTools.filter((tool) => tool.allowed).map((tool) => tool.definition.name)].map((name) => `mcp__${SERVER}__${name}`).join(',');
  const secret = loadSecret(secretFile);
  const proposals = new Map(); // id -> { id, holder, key, projectPath, from, title, prompt, at }
  const approved = new Map(); // id -> { proposal, until }：用户点了打开，等终端启动时取走，只能用一次

  const sign = (holder) => crypto.createHmac('sha256', secret).update(holder).digest('hex');

  function holderOfToken(authorization) {
    const match = /^Bearer ([a-f0-9]{16})\.([a-f0-9]{64})$/.exec(authorization || '');
    if (!match || !ID_PATTERN.test(match[1])) {
      return null;
    }
    return crypto.timingSafeEqual(Buffer.from(match[2]), Buffer.from(sign(match[1]))) ? match[1] : null;
  }

  function prune() {
    for (const [id, proposal] of proposals) {
      if (Date.now() - proposal.at > KEEP_MS) {
        proposals.delete(id);
      }
    }
    for (const [id, item] of approved) {
      if (Date.now() > item.until) {
        approved.delete(id);
      }
    }
  }

  /**
   * 加到 claude 启动命令末尾的参数。--mcp-config、--allowedTools 可以跟多个值，提示词不能直接接在它们后面，
   * 所以先写 --name 再写提示词；提示词也不能以 - 开头，否则会被当成选项。只预先允许开会话的提议（真正的确认在网页上）和 extraTools 里标了 allowed 的。
   */
  function launchFlags(holder, proposal) {
    const config = { mcpServers: { [SERVER]: { type: 'http', url, headers: { Authorization: `Bearer ${holder}.${sign(holder)}` } } } };
    // Stop 钩子连着拦 8 次，Claude Code 就不再理它；待办可能有很多件，放宽。只加在这个 Claude 上，不改你的设置文件。
    const settings = stopUrl ? {
      env: { CLAUDE_CODE_STOP_HOOK_BLOCK_CAP: '1000' },
      hooks: { Stop: [{ hooks: [{ type: 'http', url: stopUrl, timeout: 10, headers: { Authorization: `Bearer ${holder}.${sign(holder)}` } }] }] },
    } : null;
    const flags = ` --mcp-config ${shq(JSON.stringify(config))}${settings ? ` --settings ${shq(JSON.stringify(settings))}` : ''} --allowedTools ${preAllowed}`;
    onLaunch?.(holder);
    if (!proposal) {
      return flags;
    }
    const from = proposal.from
      ? `\n\n（这个会话由会话“${proposal.from}”提议，用户已同意打开。需要和它沟通或汇报结果时，用 SendMessage 发给它。）` : '';
    const prompt = proposal.prompt.startsWith('-') ? `任务：\n${proposal.prompt}` : proposal.prompt;
    return `${flags} --name ${shq(proposal.title)} ${shq(prompt + from)}`;
  }

  function propose(holder, args) {
    prune();
    const caller = callerOf(holder);
    if (!caller) {
      return { error: 'This session is no longer open in the web UI, so it cannot propose sessions.' };
    }
    const title = cleanTitle(args?.title);
    const prompt = cleanPrompt(args?.prompt);
    if (!title || [...title].length > MAX_TITLE) {
      return { error: `title must have 1 to ${MAX_TITLE} characters.` };
    }
    if (!prompt || prompt.length > MAX_PROMPT) {
      return { error: `prompt must have 1 to ${MAX_PROMPT} characters.` };
    }
    const pending = [...proposals.values()];
    if (pending.some((item) => item.holder === holder && item.title === title)) {
      return { error: 'A proposal with this title is already waiting for the user.' };
    }
    if (pending.filter((item) => item.holder === holder).length >= MAX_PER_SESSION || pending.length >= MAX_PENDING) {
      return { error: 'Too many proposals are waiting for the user. Carry on and do not retry now.' };
    }
    const id = crypto.randomBytes(8).toString('hex');
    proposals.set(id, { id, holder, key: caller.key, projectPath: caller.projectPath, from: caller.name, title, prompt, at: Date.now() });
    return {
      text: `Proposed to the user: "${title}". It has not started; the user decides in the web UI and may dismiss it. `
        + `If they accept, the session appears in ListAgents as "${title}" and you can reach it with SendMessage. `
        + 'Do not wait for it or propose it again.',
    };
  }

  async function answer(holder, message) {
    const { id, method, params } = message;
    const result = (value) => ({ jsonrpc: '2.0', id, result: value });
    switch (method) {
      case 'initialize':
        return result({
          protocolVersion: PROTOCOLS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
          capabilities: { tools: {} },
          serverInfo: { name: SERVER, version: '1.2.0' },
          instructions: INSTRUCTIONS,
        });
      case 'ping':
        return result({});
      case 'tools/list':
        return result({ tools: [TOOL_DEFINITION, ...extraTools.map((tool) => tool.definition)] });
      case 'tools/call': {
        const extra = extraTools.find((tool) => tool.definition.name === params?.name);
        if (params?.name !== TOOL && !extra) {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool' } };
        }
        let outcome;
        if (extra) {
          const caller = callerOf(holder);
          const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
          try {
            outcome = caller ? await extra.call(caller, args) : { error: 'This session is no longer open in the web UI.' };
          } catch (error) {
            console.error(`[mcp ${params.name}]`, error);
            outcome = { error: error.message };
          }
        } else {
          outcome = propose(holder, params.arguments);
        }
        return result({ content: [{ type: 'text', text: outcome.error ?? outcome.text }], isError: Boolean(outcome.error) });
      }
      default:
        return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
    }
  }

  /** MCP 的 HTTP 接口（无状态，一问一答）。返回 { status, body }。 */
  async function handle({ method, authorization, origin, body }) {
    const holder = holderOfToken(authorization);
    if (!holder || origin) { // Claude 不带 Origin；带了就是网页发来的
      return { status: 403, body: { error: '令牌无效' } };
    }
    if (method !== 'POST') {
      return { status: 405, body: { error: '只接受 POST' } };
    }
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      message = null;
    }
    if (!message || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return { status: 400, body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } } };
    }
    if (message.id === undefined) {
      return { status: 202, body: null }; // 通知
    }
    return { status: 200, body: await answer(holder, message) };
  }

  /** 给网页：等用户决定的提议。提议者已经关掉的也留着，用户仍然可以打开。 */
  function list() {
    prune();
    return [...proposals.values()].map(({ holder, ...item }) => item);
  }

  /** 用户点了“打开”：移出列表，返回提议；终端启动时凭 ID 取走（takeApproved）。 */
  function approve(id) {
    prune();
    const proposal = proposals.get(id);
    if (!proposal) {
      return null;
    }
    proposals.delete(id);
    approved.set(id, { proposal, until: Date.now() + APPROVED_MS });
    return proposal;
  }

  /** 没能启动：放回列表，让用户再试。 */
  function restore(id) {
    const item = approved.get(id);
    if (item) {
      approved.delete(id);
      proposals.set(id, item.proposal);
    }
  }

  function dismiss(id) {
    return proposals.delete(id);
  }

  /**
   * 主页“快速对话”输入框：用户自己输入的话，不用再确认，直接当作已同意。返回 ID，网页把它带在新对话的 init 里（localProposal），
   * 终端启动时取走，claude 以这段话作为第一条消息启动。没有 from，提示词里不加“由谁提议”。
   */
  function approveDirect(projectPath, text) {
    prune();
    const prompt = cleanPrompt(text);
    if (typeof projectPath !== 'string' || !projectPath || !prompt || prompt.length > MAX_PROMPT) {
      return null;
    }
    const firstLine = cleanTitle(prompt.split('\n').find((line) => line.trim()) || prompt);
    const title = [...firstLine].length > 40 ? `${[...firstLine].slice(0, 40).join('')}…` : firstLine;
    const id = crypto.randomBytes(8).toString('hex');
    approved.set(id, { proposal: { id, direct: true, projectPath, title: title || '快速对话', prompt, from: null, key: null }, until: Date.now() + APPROVED_MS });
    return id;
  }

  function takeApproved(id, projectPath) {
    prune();
    const item = typeof id === 'string' ? approved.get(id) : null;
    if (!item || item.proposal.projectPath !== projectPath) {
      return null;
    }
    approved.delete(id);
    return item.proposal;
  }

  return { holderOfToken, launchFlags, handle, list, approve, approveDirect, restore, dismiss, takeApproved };
}
