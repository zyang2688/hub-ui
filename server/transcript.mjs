// 手机阅读视图（reader.js）要的对话内容：把 Claude Code 的对话记录（~/.claude/projects/*/<会话 ID>.jsonl）整理成一条条消息。
//
// 记录格式不是公开接口，这里只认几种行，认不出来的就不显示（终端里照样能看）：
//   - user：你发的消息（origin.kind 是 human）、工具结果（tool_result）、! 命令和斜杠命令的输入输出。isMeta、压缩摘要等不显示。
//   - assistant：Claude 的回答，每个内容块一行：text、thinking、tool_use。
//   - attachment：queued_command 是 Claude 干活时你插进去的话。
//   - system：compact_boundary 是上文被压缩的地方。
//   - queue-operation：排队还没送出的消息。
// 每行有 uuid 和 parentUuid，回退（rewind）或编辑后会分叉；从最新的一行沿 parentUuid 往回走，就是现在这条对话。
//
// 对话记录可能有几百 MB，第一次只读最后 TAIL_BYTES，之后只读新增的部分。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLAUDE_DIR } from './config.mjs';
import readline from 'node:readline';

import { TODO_MARK } from './todos.mjs';

const PROJECTS_DIR = path.join(CLAUDE_DIR, 'projects');
const SAFE_ID = /^[A-Za-z0-9_.:-]+$/;
const TAIL_BYTES = 24 * 1024 * 1024;
const MAX_LINE = 64 * 1024 * 1024;
const MAX_TEXT = 200 * 1024; // 一条回答最多给这么多字
const MAX_RESULT = 4000; // 工具结果只给开头，全文在终端里看
const MAX_DETAIL = 3000;
const MAX_IMAGE = 1500 * 1024; // base64 长度；更大的图片只显示占位
const KEEP = 20; // 最多同时缓存几个会话
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}\n…（后面还有 ${text.length - max} 个字符，在终端里看）` : text);
export const plain = (text) => String(text ?? '').replace(ANSI, '');
export const stripReminders = (text) => text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
export const tagged = (text, tag) => {
  const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(text); // 可以带属性，比如 <agent-message from="…">
  return match ? match[1] : null;
};

/** 会话 ID 对应的对话记录文件；找不到返回 null。 */
// Claude Code 自己塞进对话的消息：后台任务结束、其他会话发来的、子任务交回的结果等。
// 它们记成 user 消息或排队的消息，但不是你说的话。标签名带连字符的都算（HTML 标签名里没有连字符）。
const AUTOMATIC = /^\s*(?:<[a-z]+(?:-[a-z]+)+[\s>/]|\[Cross-session [a-z ]+\])/;
const IDLE_NOTICE = /^\s*\[Cross-session idle notice\]\s*"([^"]*)"/; // 别的会话忙完了，Claude 之前让它空下来时说一声
export const looksAutomatic = (text) => typeof text === 'string' && AUTOMATIC.test(text);
const attribute = (text, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(text)?.[1] ?? null;
const OTHERS_NOTE = /<artifact-content-authored-by-others\/>[\s\S]*$/;

// 把自动发来的消息变成一行说明（点开看内容）。origin 是记录里的 origin（附件里的或消息自己的）。
export function automaticEvent(text, origin) {
  const body = stripReminders(String(text ?? ''));
  if (/^\s*<task-notification[\s>]/.test(body)) {
    const status = tagged(body, 'status')?.trim() || '';
    const summary = tagged(body, 'summary')?.trim() || '';
    const named = /^(?:Background (?:command|task|agent)|Agent|Task) "([\s\S]*)" (?:completed|failed|finished|was stopped|was killed|stopped|exited)/i.exec(summary);
    const failed = /fail|error/i.test(status) || /exit code [1-9]/.test(summary);
    const label = failed ? '后台任务失败' : /kill|stop|cancel/i.test(status) ? '后台任务已停止' : /complete|done|success/i.test(status) ? '后台任务完成' : '后台任务有消息';
    const result = tagged(body, 'result')?.trim();
    const output = tagged(body, 'output-file')?.trim();
    const detail = [summary, result, output ? `输出文件：${output}` : ''].filter(Boolean).join('\n\n');
    return { kind: 'event', icon: 'task', label, summary: named ? named[1] : summary, detail: clip(detail, MAX_DETAIL), error: failed };
  }
  if (/^\s*<cross-session-message[\s>]/.test(body)) {
    const inner = (tagged(body, 'cross-session-message') ?? body).replace(OTHERS_NOTE, '').trim();
    const from = attribute(body, 'from-name') || origin?.name || '';
    return { kind: 'event', icon: 'peer', label: '其他会话发来消息', summary: from, detail: clip(inner, MAX_DETAIL), markdown: true };
  }
  if (/^\s*<agent-message[\s>]/.test(body)) {
    let report = typeof origin?.handbackReportText === 'string' ? origin.handbackReportText : null;
    if (report === null) {
      const inner = tagged(body, 'agent-message') ?? body;
      const start = inner.indexOf('The report follows:');
      report = (start >= 0 ? inner.slice(start + 'The report follows:'.length) : inner).replace(/^ {2}/gm, '').trim();
    }
    const handback = origin?.handback === true || /\[Subagent hand-back\]/.test(body);
    return { kind: 'event', icon: 'agent', label: handback ? '子任务交回结果' : '子任务发来消息', summary: origin?.name || '', detail: clip(report.replace(OTHERS_NOTE, '').trim(), MAX_DETAIL), markdown: true };
  }
  const idle = IDLE_NOTICE.exec(body);
  if (idle) {
    const note = /«([\s\S]*?)»/.exec(body)?.[1]?.trim();
    const clock = /finished a turn at ([\d:]+)/.exec(body)?.[1];
    return {
      kind: 'event', icon: 'peer', label: '另一个会话忙完了', summary: idle[1].startsWith('uds:') ? '' : idle[1],
      detail: [`${clock ? `${clock} 做完了一轮。` : ''}这是 Claude Code 自动发来的：这个会话之前请它空下来时通知一声。`, note ? `它在做的：${note}` : ''].filter(Boolean).join('\n\n'),
    };
  }
  const tag = /^\s*<([a-z]+(?:-[a-z]+)+)/.exec(body)?.[1];
  const kind = origin?.kind;
  const label = kind === 'peer' ? '其他会话发来消息' : kind === 'task-notification' ? '后台任务有消息' : '自动发来的消息';
  return { kind: 'event', icon: kind === 'peer' ? 'peer' : 'task', label, summary: tag || origin?.name || '', detail: clip(body.replace(OTHERS_NOTE, '').trim(), MAX_DETAIL) };
}

export function transcriptFile(sessionId, projectsDir = PROJECTS_DIR) {
  if (!SAFE_ID.test(sessionId ?? '')) {
    return null;
  }
  let dirs;
  try {
    dirs = fs.readdirSync(projectsDir);
  } catch {
    return null;
  }
  for (const dir of dirs) {
    const file = path.join(projectsDir, dir, `${sessionId}.jsonl`);
    if (fs.existsSync(file)) {
      return file;
    }
  }
  return null;
}

// 工具调用显示成一行：干了什么、对什么。detail 是点开后看到的输入。
const TOOL_LABELS = {
  Bash: '运行命令', BashOutput: '查看命令输出', KillShell: '停止命令', Read: '读取', Write: '写入', Edit: '编辑', MultiEdit: '编辑',
  NotebookEdit: '编辑笔记本', Grep: '搜索', Glob: '查找文件', WebFetch: '读取网页', WebSearch: '搜索网页', Agent: '子任务', Task: '子任务',
  TodoWrite: '更新待办', Skill: '使用技能', ToolSearch: '加载工具', AskUserQuestion: '提问', ExitPlanMode: '提交计划',
};

export function describeTool(name, input) {
  const value = input && typeof input === 'object' ? input : {};
  const text = (item) => (typeof item === 'string' ? item : '');
  let label = TOOL_LABELS[name];
  let summary = '';
  let detail = '';
  if (name.startsWith('mcp__')) {
    const [, server = '', tool = ''] = name.split('__');
    label = tool.replace(/_/g, ' ');
    summary = server.replace(/^claude_ai_/, '').replace(/[-_]/g, ' ');
    detail = JSON.stringify(value, null, 2);
  } else if (name === 'Bash') {
    summary = text(value.description) || text(value.command).split('\n')[0];
    detail = text(value.command);
  } else if (['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(name)) {
    summary = text(value.file_path || value.notebook_path);
    if (name === 'Edit') {
      detail = `- ${text(value.old_string).split('\n').join('\n- ')}\n+ ${text(value.new_string).split('\n').join('\n+ ')}`;
    } else if (name === 'Write') {
      detail = text(value.content);
    }
  } else if (name === 'Grep' || name === 'Glob') {
    summary = [text(value.pattern), text(value.path)].filter(Boolean).join('  ');
  } else if (name === 'WebFetch') {
    summary = text(value.url);
  } else if (name === 'WebSearch') {
    summary = text(value.query);
  } else if (name === 'Agent' || name === 'Task') {
    summary = text(value.description);
    detail = text(value.prompt);
  } else if (name === 'TodoWrite' && Array.isArray(value.todos)) {
    detail = value.todos.map((todo) => `${todo.status === 'completed' ? '☑' : todo.status === 'in_progress' ? '▶' : '☐'} ${text(todo.content)}`).join('\n');
  } else if (name === 'Skill') {
    summary = text(value.skill);
  } else {
    detail = Object.keys(value).length ? JSON.stringify(value, null, 2) : '';
  }
  // 读写的是哪个文件：网页上点开这一步时显示成文件卡片（图片显示缩略图），点开预览
  const file = ['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(name) ? text(value.file_path || value.notebook_path) : '';
  return { label: label || name, summary: clip(plain(summary), 300), detail: clip(plain(detail), MAX_DETAIL), ...(file.startsWith('/') ? { file } : {}) };
}

export function resultText(content) {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content.map((block) => (block?.type === 'text' ? block.text : block?.type === 'image' ? '[图片]' : '')).join('\n');
}

function imageOf(block) {
  const source = block?.source;
  if (source?.type !== 'base64' || typeof source.data !== 'string' || !/^image\/(png|jpeg|gif|webp)$/.test(source.media_type)) {
    return null;
  }
  return source.data.length > MAX_IMAGE ? { large: true } : { url: `data:${source.media_type};base64,${source.data}` };
}

// 后台任务：后台跑的命令（Bash run_in_background）和子智能体（Agent / Task）。按工具调用 ID 记：
// { id, kind: command | agent, description, detail, agentType, background, taskId, agentId, outputPath,
//   status: running | completed | failed | killed, summary, startedAt, endedAt, durationMs, tokens }
const TASK_STATUS = { completed: 'completed', failed: 'failed', killed: 'killed', stopped: 'killed', error: 'failed' };

function firstLine(text) {
  return String(text || '').split('\n').find((line) => line.trim())?.trim().slice(0, 160) ?? '';
}

class Transcript {
  constructor(file, { sidechain = false } = {}) {
    this.file = file;
    this.sidechain = sidechain; // 子智能体自己的记录：每行都是 isSidechain
    this.epoch = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    this.offset = 0;
    this.rest = Buffer.alloc(0);
    this.started = false; // 第一次读过了
    this.truncated = false; // 文件太大，开头没读
    this.nodes = new Map(); // uuid -> { parent, items: [id] }
    this.leaf = null;
    this.items = new Map(); // id -> item
    this.tools = new Map(); // tool_use_id -> item
    this.nextId = 1;
    this.rev = 0;
    this.order = null; // 现在这条对话的消息 ID；null 表示要重算
    this.orderRev = 0;
    this.queue = []; // 排队还没送出的：[{ text, at }]
    this.taken = 0; // 出队了、还不知道是哪一条的个数，见 queued
    this.queueRev = 0;
    this.tasks = new Map(); // 工具调用 ID -> 后台任务
  }

  /** 后台任务完成、失败、被停止的通知（<task-notification>）。 */
  noteTask(text, at) {
    if (typeof text !== 'string' || !text.includes('<task-notification>')) {
      return;
    }
    const useId = tagged(text, 'tool-use-id')?.trim();
    const taskId = tagged(text, 'task-id')?.trim();
    const task = (useId && this.tasks.get(useId)) || [...this.tasks.values()].find((item) => taskId && (item.taskId === taskId || item.agentId === taskId));
    if (!task) {
      return;
    }
    const status = TASK_STATUS[String(tagged(text, 'status') || '').trim().toLowerCase()];
    if (status) {
      task.status = status;
      task.endedAt = task.endedAt || at || Date.now();
    }
    const summary = tagged(text, 'summary');
    if (summary) {
      task.summary = plain(summary).trim().slice(0, 300);
    }
  }

  add(item) {
    item.id = this.nextId;
    this.nextId += 1;
    item.rev = ++this.rev;
    this.items.set(item.id, item);
    return item.id;
  }

  touch(item) {
    item.rev = ++this.rev;
  }

  // 压缩后重新读入的文件、恢复的技能，补进“上文已压缩”的详情
  compactAttachment(attachment) {
    const note = this.compactNote;
    const info = note.compact;
    if (attachment.type === 'compact_file_reference' && typeof attachment.filename === 'string') {
      info.files.push(attachment.displayPath || attachment.filename);
    } else if (attachment.type === 'invoked_skills' && Array.isArray(attachment.skills)) {
      attachment.skills.forEach((skill) => { if (skill?.name && !info.skills.includes(skill.name)) { info.skills.push(skill.name); } });
      this.compactNote = null; // 技能是最后一条，之后的附件和这次压缩无关
    }
    note.detail = compactDetail(info);
    this.touch(note);
  }

  /** 读新增的部分。文件变短了（被重写）返回 false，调用方换一个新的。 */
  async update() {
    let stat;
    try {
      stat = await fs.promises.stat(this.file);
    } catch {
      return true;
    }
    if (stat.size < this.offset) {
      return false;
    }
    if (!this.started) {
      this.started = true;
      if (stat.size > TAIL_BYTES) {
        this.offset = stat.size - TAIL_BYTES;
        this.truncated = true;
        this.skipFirst = true; // 从一行中间开始的，扔掉这半行
      }
    }
    if (stat.size === this.offset) {
      return true;
    }
    const handle = await fs.promises.open(this.file, 'r');
    try {
      const length = stat.size - this.offset;
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, this.offset);
      this.offset = stat.size;
      this.consume(Buffer.concat([this.rest, buffer]));
    } finally {
      await handle.close();
    }
    return true;
  }

  consume(data) {
    let start = 0;
    let changed = false;
    for (;;) {
      const end = data.indexOf(10, start);
      if (end < 0) {
        break;
      }
      const line = data.subarray(start, end);
      start = end + 1;
      if (this.skipFirst) {
        this.skipFirst = false;
        continue;
      }
      changed = this.line(line) || changed;
    }
    this.rest = data.length - start > MAX_LINE ? Buffer.alloc(0) : Buffer.from(data.subarray(start));
    if (changed) {
      this.order = null;
    }
  }

  line(buffer) {
    if (buffer.includes('"type":"queue-operation"')) {
      try {
        this.queued(JSON.parse(buffer.toString('utf8')));
      } catch { /* 半行或别的格式 */ }
      return false;
    }
    if (!buffer.includes('"uuid"')) {
      return false;
    }
    let record;
    try {
      record = JSON.parse(buffer.toString('utf8'));
    } catch {
      return false;
    }
    if (!['user', 'assistant', 'attachment', 'system'].includes(record?.type) || typeof record.uuid !== 'string' || (record.isSidechain && !this.sidechain)) {
      return false;
    }
    const node = { parent: record.parentUuid || record.logicalParentUuid || null, items: [] };
    this.nodes.set(record.uuid, node);
    this.leaf = record.uuid;
    const at = Date.parse(record.timestamp) || null;
    const push = (item) => {
      // id 是读的顺序，重新读（重启、换缓存、文件太长只读末尾）就会变；uid 跟着记录走，网页靠它接上原来的位置
      const stored = { at, uid: `${record.uuid}:${node.items.length}`, ...item };
      node.items.push(this.add(stored));
      return stored;
    };
    if (record.type === 'assistant') {
      this.assistant(record, push);
    } else if (record.type === 'user') {
      this.user(record, push);
    } else if (record.type === 'attachment') {
      const attachment = record.attachment;
      if (this.compactNote && (attachment?.type === 'compact_file_reference' || attachment?.type === 'invoked_skills')) {
        this.compactAttachment(attachment);
      } else if (attachment?.type === 'queued_command' && typeof attachment.prompt === 'string') {
        const kind = attachment.origin?.kind;
        // 你插进去的话：humanTurn 为 true，或 origin 是 human；老版本两样都没有，就看内容像不像自动发来的
        const human = attachment.humanTurn === true || kind === 'human'
          || (attachment.humanTurn !== false && !kind && !looksAutomatic(attachment.prompt));
        if (human) {
          push({ kind: 'user', text: clip(attachment.prompt, MAX_TEXT), queued: true });
        } else if (attachment.humanTurn !== false || kind) {
          push(automaticEvent(attachment.prompt, attachment.origin));
        }
        this.dequeue(attachment.prompt);
      }
    } else if (record.subtype === 'compact_boundary') {
      // 终端里这一处显示 Conversation compacted，下面跟着重新读入的文件、Skills restored（压缩前用过的技能重新载入）。
      // 这些在记录里是紧跟着的几条附件，见 compactAttachment，收进这条提示的详情里。
      this.compactNote = push({ kind: 'note', text: compactTitle(record), compact: { meta: compactMeta(record), files: [], skills: [] } });
      this.compactNote.detail = compactDetail(this.compactNote.compact);
    } else if (record.subtype === 'turn_duration' && Number.isFinite(record.durationMs)) {
      // 一轮做完：终端里的“✻ Baked for 7m 32s · done 3:18 AM”（动词是随机的，记录里只有用时）
      push({ kind: 'turn', durationMs: record.durationMs });
    } else if (record.subtype === 'local_command' && typeof record.content === 'string') {
      const output = tagged(record.content, 'local-command-stdout') ?? tagged(record.content, 'local-command-stderr');
      if (output?.trim()) {
        push({ kind: 'output', text: clip(plain(output).trim(), MAX_RESULT) });
      }
    }
    return true;
  }

  assistant(record, push) {
    this.settleTaken(); // Claude 已经在回答了，送达的那条内容对不上（比如带图片）也算送出去了
    const content = record.message?.content;
    if (!Array.isArray(content)) {
      return;
    }
    for (const block of content) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim() && block.text.trim() !== '(no content)') {
        push({ kind: 'text', text: clip(block.text, MAX_TEXT), error: Boolean(record.isApiErrorMessage) });
      } else if (block?.type === 'thinking' || block?.type === 'redacted_thinking') {
        push({ kind: 'thinking', ms: Number.isFinite(record.thinkingDurationMs) ? record.thinkingDurationMs : null });
      } else if (block?.type === 'tool_use' && typeof block.name === 'string') {
        const item = push({ kind: 'tool', name: block.name, toolId: typeof block.id === 'string' ? block.id : null, ...describeTool(block.name, block.input), result: null, error: false, done: false });
        if (typeof block.id === 'string') {
          this.tools.set(block.id, item);
          const input = block.input || {};
          const startedAt = Date.parse(record.timestamp) || null;
          if (block.name === 'Bash' && input.run_in_background) {
            this.tasks.set(block.id, {
              id: block.id, kind: 'command', description: firstLine(input.description) || firstLine(input.command),
              detail: String(input.command || '').slice(0, MAX_DETAIL), status: 'running', startedAt,
            });
            item.task = block.id;
          } else if (block.name === 'Agent' || block.name === 'Task') {
            this.tasks.set(block.id, {
              id: block.id, kind: 'agent', description: firstLine(input.description) || firstLine(input.prompt),
              detail: String(input.prompt || '').slice(0, MAX_DETAIL), agentType: typeof input.subagent_type === 'string' ? input.subagent_type : null,
              background: Boolean(input.run_in_background), status: 'running', startedAt,
            });
            item.task = block.id;
          }
        }
      }
    }
  }

  user(record, push) {
    const content = record.message?.content;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    for (const block of blocks) {
      if (block?.type !== 'tool_result') {
        continue;
      }
      const item = this.tools.get(block.tool_use_id);
      if (item) {
        item.result = clip(plain(resultText(block.content)).trimEnd(), MAX_RESULT);
        // 结果里的图片（读的图片、截图）不放进这里，太大；只记几张，网页点开时按 toolImage 单独要
        const shots = Array.isArray(block.content) ? block.content.filter((part) => part?.type === 'image' && part.source?.type === 'base64').length : 0;
        if (shots) {
          item.images = shots;
        }
        item.error = block.is_error === true;
        item.done = true;
        this.touch(item);
      }
      const task = this.tasks.get(block.tool_use_id);
      const result = record.toolUseResult && typeof record.toolUseResult === 'object' ? record.toolUseResult : {};
      // Claude 用 TaskStop（老版本 KillShell）停掉的后台任务：只有这条结果，之后不会再有 <task-notification>
      const stoppedId = typeof result.task_id === 'string' ? result.task_id : typeof result.shell_id === 'string' ? result.shell_id : null;
      if (stoppedId && /\b(stopped|killed)\b/i.test(String(result.message || ''))) {
        const stopped = [...this.tasks.values()].find((item) => item.taskId === stoppedId || item.agentId === stoppedId);
        if (stopped && stopped.status === 'running') {
          stopped.status = 'killed';
          stopped.endedAt = Date.parse(record.timestamp) || Date.now();
        }
      }
      if (task && block.is_error === true) {
        task.status = 'failed';
        task.endedAt = Date.parse(record.timestamp) || Date.now();
      } else if (task?.kind === 'command') {
        if (typeof result.backgroundTaskId === 'string') { task.taskId = result.backgroundTaskId; }
        if (typeof result.backgroundOutputPath === 'string') { task.outputPath = result.backgroundOutputPath; }
      } else if (task?.kind === 'agent') {
        if (typeof result.agentId === 'string') { task.agentId = result.agentId; }
        if (Number.isFinite(result.totalDurationMs)) { task.durationMs = result.totalDurationMs; }
        if (Number.isFinite(result.totalTokens)) { task.tokens = result.totalTokens; }
        if (result.status === 'completed') {
          task.status = 'completed';
          task.endedAt = Date.parse(record.timestamp) || Date.now();
        }
      }
    }
    const said = blocks.filter((block) => block?.type === 'text').map((block) => block.text).join('\n');
    if (this.taken && said && this.dequeue(said)) {
      this.taken -= 1;
    }
    this.noteTask(said, Date.parse(record.timestamp) || null);
    // 待办交给 Claude 的那一刻（Stop 钩子，或者你点了“开始”）：一行小字，不当作你说的话
    const said1 = typeof content === 'string' ? content : Array.isArray(content) && content.length === 1 ? content[0]?.text : null;
    const todo = typeof said1 === 'string' && TODO_MARK.exec(said1);
    if (todo) {
      const body = said1.slice(todo[0].length).trim();
      const nudge = /^(?:这一件|#\d+(?:、#\d+)* 这 \d+ 件)还标着正在做/.exec(body);
      const text = body.replace(/\s*（这是(?:用户排的|你自己记下的)待办[\s\S]*$/, '');
      push(nudge ? { kind: 'event', icon: 'list', label: `问 Claude 待办 ${/^#[\d、#]+/.exec(body)?.[0] ?? `#${todo[1]}`} 做完没有` } : { kind: 'event', icon: 'list', label: `开始做待办 #${todo[1]}`, summary: firstLine(text), detail: text });
      return;
    }
    if (record.isMeta && typeof content === 'string' && IDLE_NOTICE.test(content)) {
      push(automaticEvent(content, record.origin));
      return;
    }
    if (record.isMeta || record.isCompactSummary || record.isVisibleInTranscriptOnly || record.toolUseResult !== undefined) {
      return;
    }
    const text = stripReminders(blocks.filter((block) => block?.type === 'text').map((block) => block.text).join('\n'));
    const images = blocks.map(imageOf).filter(Boolean);
    if (!text && !images.length) {
      return;
    }
    const command = tagged(text, 'bash-input');
    if (command !== null) {
      push({ kind: 'command', text: command.trim() });
      return;
    }
    if (/<bash-stdout>|<bash-stderr>/.test(text)) {
      const output = [tagged(text, 'bash-stdout'), tagged(text, 'bash-stderr')].filter((part) => part && part.trim()).join('\n');
      push({ kind: 'output', text: clip(plain(output).trim() || '（没有输出）', MAX_RESULT) });
      return;
    }
    const slash = tagged(text, 'command-name');
    if (slash !== null) {
      const args = tagged(text, 'command-args')?.trim();
      push({ kind: 'user', text: `${slash.trim()}${args ? ` ${args}` : ''}`, slash: true });
      return;
    }
    const local = tagged(text, 'local-command-stdout') ?? tagged(text, 'local-command-stderr');
    if (local !== null) {
      if (plain(local).trim()) {
        push({ kind: 'output', text: clip(plain(local).trim(), MAX_RESULT) });
      }
      return;
    }
    if (/^\[Request interrupted by user/.test(text)) {
      push({ kind: 'note', text: '已中断' });
      return;
    }
    const origin = record.origin?.kind;
    if ((origin && origin !== 'human') || (!origin && looksAutomatic(text))) {
      push(automaticEvent(text, record.origin));
      return;
    }
    // 粘贴的大段文字，Claude Code 会包一层 <pasted_content>，显示时去掉
    const shown = text.replace(/\[Image #\d+\]\s*/g, '').replace(/<\/?pasted_content(?:\s[^>]*)?>\n?/g, '').trim();
    push({ kind: 'user', text: clip(shown, MAX_TEXT), images });
  }

  queued(record) {
    const content = typeof record.content === 'string' ? record.content : null;
    this.noteTask(content, Date.parse(record.timestamp) || null);
    // 出队的记录不写是哪一条，也不一定是最早的（通知排在你的话后面；退出的 Claude 没送出去的会一直留在前面）。
    // 送达的消息紧跟着就来，按内容对上再去掉（见 user）；等到下一次排队操作还没对上的，才当作是最早的那条。
    this.settleTaken();
    if (record.operation === 'enqueue' && content) {
      this.queue.push({ text: content, at: Date.parse(record.timestamp) || 0 });
    } else if (record.operation === 'popAll') {
      this.queue = [];
    } else if (record.operation === 'dequeue') {
      if (this.queue.length === 1) { this.queue = []; } else { this.taken += 1; return; }
    } else if (record.operation === 'remove' && content) {
      this.dequeue(content);
      return;
    } else {
      return;
    }
    this.queueRev = ++this.rev;
  }

  dequeue(content) {
    const index = this.queue.findIndex((item) => item.text === content);
    if (index >= 0) {
      this.queue.splice(index, 1);
      this.queueRev = ++this.rev;
    }
    return index >= 0;
  }

  settleTaken() {
    if (this.taken) {
      this.queue.splice(0, this.taken);
      this.taken = 0;
      this.queueRev = ++this.rev;
    }
  }

  /** 现在这个 Claude 是什么时候启动的：之前排的队随着旧进程没了，不会再送出去。 */
  dropQueueBefore(since) {
    const kept = this.queue.filter((item) => item.at >= since);
    if (kept.length !== this.queue.length) {
      this.queue = kept;
      this.queueRev = ++this.rev;
    }
  }

  // 从最新的一行往回走。
  currentOrder() {
    if (this.order) {
      return this.order;
    }
    const chain = [];
    const seen = new Set();
    let at = this.leaf;
    let missing = false;
    while (at && !seen.has(at)) {
      seen.add(at);
      const node = this.nodes.get(at);
      if (!node) {
        missing = true; // 开头没读，或者引用了没读到的行
        break;
      }
      chain.push(node);
      at = node.parent;
    }
    const order = chain.reverse().flatMap((node) => node.items);
    const before = this.order ?? [];
    this.order = order;
    this.cutOff = missing && this.truncated;
    if (order.length !== before.length || order.some((id, index) => id !== before[index])) {
      this.orderRev = ++this.rev;
    }
    return order;
  }

  /**
   * 用 /rewind 退回到了这条消息之前。Claude Code 这时什么都不写，要等你发下一条才在记录里分叉，
   * 所以由网页告诉我们：从这条的上一行算起，后面的先不显示。新的记录一来，又按记录走。
   */
  rewind(itemId) {
    const item = this.items.get(itemId);
    if (item?.kind !== 'user' || !this.currentOrder().includes(itemId)) {
      return false;
    }
    for (const node of this.nodes.values()) {
      if (node.items.includes(itemId)) {
        this.leaf = node.parent;
        this.order = null;
        return true;
      }
    }
    return false;
  }

  /** 给网页：since 之后变过的消息。epoch 不同或 since 为 0 时给全部。 */
  snapshot(epoch, since) {
    const order = this.currentOrder();
    const full = epoch !== this.epoch || !(since > 0);
    if (!full && since >= this.rev) {
      return { epoch: this.epoch, rev: this.rev, same: true };
    }
    const onPath = new Set(order);
    const items = [];
    for (const id of order) {
      const item = this.items.get(id);
      if (full || item.rev > since) {
        items.push(item);
      }
    }
    return {
      epoch: this.epoch,
      rev: this.rev,
      order: full || this.orderRev > since ? order : undefined,
      items: items.filter((item) => onPath.has(item.id)),
      queue: full || this.queueRev > since ? this.queue.map((item) => item.text).filter((text) => !looksAutomatic(text)) : undefined, // 自动发来的不算你排队的话
      truncated: Boolean(this.cutOff),
    };
  }
}

/** 按会话缓存读过的对话记录。 */
function compactMeta(record) {
  let meta = record.compactMetadata;
  if (typeof meta === 'string') {
    try { meta = JSON.parse(meta); } catch { meta = null; }
  }
  return meta && typeof meta === 'object' ? meta : {};
}

function tokens(value) {
  return value >= 10000 ? `${Math.round(value / 1000) / 10} 万` : String(value);
}

function compactTitle(record) {
  const meta = compactMeta(record);
  const how = meta.trigger === 'manual' ? '已压缩' : '已自动压缩';
  return Number.isFinite(meta.preTokens) && Number.isFinite(meta.postTokens)
    ? `上文${how}（${tokens(meta.preTokens)} → ${tokens(meta.postTokens)} token）`
    : `上文${how}`;
}

function compactDetail(info) {
  const lines = ['对话太长，Claude Code 把前面的内容压成了一份摘要，后面接着做。'];
  if (info.meta.trigger === 'manual') { lines[0] = '你用 /compact 把前面的内容压成了一份摘要，后面接着做。'; }
  if (info.files.length) { lines.push('', `重新读入的文件（${info.files.length}）：`, ...info.files.map((file) => `  ${file}`)); }
  if (info.skills.length) { lines.push('', `恢复的技能（终端里的 Skills restored）：${info.skills.join('、')}`); }
  return lines.join('\n');
}

export function createTranscripts({ projectsDir = PROJECTS_DIR } = {}) {
  const cache = new Map(); // sessionId -> Transcript

  async function load(sessionId) {
    const file = transcriptFile(sessionId, projectsDir);
    if (!file) {
      return null;
    }
    let transcript = cache.get(sessionId);
    if (!transcript || transcript.file !== file) {
      transcript = new Transcript(file);
    }
    cache.delete(sessionId); // 放到最后，最近用过的
    cache.set(sessionId, transcript);
    if (!(await transcript.update())) {
      transcript = new Transcript(file);
      cache.set(sessionId, transcript);
      await transcript.update();
    }
    while (cache.size > KEEP) {
      cache.delete(cache.keys().next().value);
    }
    return transcript;
  }

  // 子智能体的记录在 <会话 ID>/subagents/agent-<agentId>.jsonl，旁边的 .meta.json 里 finished 表示做完了
  const agentCache = new Map(); // 文件 -> Transcript
  const imageCache = new Map();

  // 一行一行找含这个工具调用 ID 的结果记录；先用字符串查一下再解析，大记录也快
  async function findToolImage(file, toolId, index) {
    const lines = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        if (!line.includes(toolId) || !line.includes('"tool_result"')) {
          continue;
        }
        let record;
        try {
          record = JSON.parse(line);
        } catch {
          continue;
        }
        const content = Array.isArray(record?.message?.content) ? record.message.content : [];
        const result = content.find((block) => block?.type === 'tool_result' && block.tool_use_id === toolId);
        if (!result) {
          continue;
        }
        const image = (Array.isArray(result.content) ? result.content : []).filter((part) => part?.type === 'image' && part.source?.type === 'base64')[index];
        const type = image?.source?.media_type;
        if (!image || !/^image\/(png|jpeg|gif|webp)$/.test(type) || typeof image.source.data !== 'string') {
          return null;
        }
        return { type, data: Buffer.from(image.source.data, 'base64') };
      }
    } catch {
      return null;
    } finally {
      lines.close();
    }
    return null;
  }

  function subagentFile(transcript, sessionId, agentId, ext) {
    return SAFE_ID.test(agentId ?? '') ? path.join(path.dirname(transcript.file), sessionId, 'subagents', `agent-${agentId}${ext}`) : null;
  }

  // 这个会话现在由哪个 Claude 进程在跑：~/.claude/sessions/<pid>.json 里的 startedAt（进程还活着才算）。
  // 没有在跑的 Claude 返回 0。两秒内重复用。
  const sessionsDir = path.join(path.dirname(projectsDir), 'sessions');
  const liveCache = new Map();
  function liveSince(sessionId) {
    const cached = liveCache.get(sessionId);
    if (cached && Date.now() - cached.at < 2000) {
      return cached.since;
    }
    let since = 0;
    let names = [];
    try {
      names = fs.readdirSync(sessionsDir);
    } catch {
      names = [];
    }
    for (const name of names) {
      if (!name.endsWith('.json')) {
        continue;
      }
      try {
        const record = JSON.parse(fs.readFileSync(path.join(sessionsDir, name), 'utf8'));
        if (record?.sessionId !== sessionId || !Number.isInteger(record.pid)) {
          continue;
        }
        process.kill(record.pid, 0); // 进程不在了会抛错
        since = Math.max(since, Number(record.startedAt) || 1);
      } catch {
        // 进程已经退出、或者正在写入
      }
    }
    liveCache.set(sessionId, { at: Date.now(), since });
    return since;
  }

  function finished(transcript, sessionId, task) {
    // 还标着在跑、却是在现在这个 Claude 进程启动之前开的（或者现在根本没有 Claude 在跑）：Claude 退出时
    // 后台任务跟着结束、也不会再有通知，界面上不能一直算它在跑。
    if (task.status === 'running') {
      const since = liveSince(sessionId);
      if (!since || (task.startedAt && task.startedAt < since - 5000)) {
        return { ...task, status: 'lost' };
      }
    }
    if (task.kind !== 'agent' || task.status !== 'running' || !task.agentId) {
      return task;
    }
    try {
      const meta = JSON.parse(fs.readFileSync(subagentFile(transcript, sessionId, task.agentId, '.meta.json'), 'utf8'));
      return meta?.finished === true ? { ...task, status: 'completed' } : task;
    } catch {
      return task;
    }
  }

  // 后台命令的输出文件：只读 Claude 记下的那个，而且得在临时目录或 ~/.claude 里、名字是 <任务 ID>.output
  async function outputTail(task) {
    if (!task.outputPath || !task.taskId || path.basename(task.outputPath) !== `${task.taskId}.output`) {
      return null;
    }
    let real;
    try {
      real = await fs.promises.realpath(task.outputPath);
    } catch {
      return null;
    }
    const roots = [os.tmpdir(), '/tmp', '/private/tmp', CLAUDE_DIR].map((root) => { try { return fs.realpathSync(root); } catch { return root; } });
    if (!roots.some((root) => real === root || real.startsWith(`${root}${path.sep}`))) {
      return null;
    }
    const handle = await fs.promises.open(real, 'r');
    try {
      const { size } = await handle.stat();
      const length = Math.min(size, 64 * 1024);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      return { text: plain(buffer.toString('utf8')), size, cut: size > length };
    } finally {
      await handle.close();
    }
  }

  return {
    /** 没有这个会话的记录（新对话还没开始）返回 null。 */
    async read(sessionId, epoch, since) {
      const transcript = await load(sessionId);
      const started = transcript?.queue.length ? liveSince(sessionId) : 0;
      if (started > 1) {
        transcript.dropQueueBefore(started - 5000);
      }
      return transcript ? transcript.snapshot(epoch, since) : null;
    },

    /** 退回到一条消息之前，见 Transcript.rewind。epoch 对不上说明网页上的编号已经过时。 */
    async rewind(sessionId, epoch, itemId) {
      const transcript = await load(sessionId);
      return Boolean(transcript && transcript.epoch === epoch && transcript.rewind(itemId));
    },

    /** 一个工具调用结果里的第 index 张图：{ type, data: Buffer }，没有返回 null。主会话和子智能体的记录里都找。 */
    async toolImage(sessionId, toolId, index) {
      const transcript = await load(sessionId);
      if (!transcript || !SAFE_ID.test(toolId) || !Number.isInteger(index) || index < 0) {
        return null;
      }
      const cacheKey = `${sessionId}/${toolId}/${index}`;
      if (imageCache.has(cacheKey)) {
        return imageCache.get(cacheKey);
      }
      const files = [transcript.file];
      const subagents = path.join(path.dirname(transcript.file), sessionId, 'subagents');
      try {
        files.push(...fs.readdirSync(subagents).filter((name) => name.endsWith('.jsonl')).map((name) => path.join(subagents, name)));
      } catch {
        // 没有子智能体
      }
      for (const file of files) {
        const found = await findToolImage(file, toolId, index);
        if (found) {
          imageCache.set(cacheKey, found);
          if (imageCache.size > 40) {
            imageCache.delete(imageCache.keys().next().value);
          }
          return found;
        }
      }
      return null;
    },

    /** 这个会话的后台任务，新的在前。 */
    async tasks(sessionId) {
      const transcript = await load(sessionId);
      if (!transcript) {
        return [];
      }
      return [...transcript.tasks.values()].map((task) => finished(transcript, sessionId, task))
        .map(({ outputPath, ...task }) => task)
        .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
    },

    /** 一个后台任务的内容：命令给输出的末尾，子智能体给它自己的对话（和 read 一样按 epoch/since 增量给）。 */
    async task(sessionId, id, epoch, since) {
      const transcript = await load(sessionId);
      const raw = transcript?.tasks.get(id);
      if (!raw) {
        return null;
      }
      const task = finished(transcript, sessionId, raw);
      const { outputPath, ...info } = task;
      if (task.kind === 'command') {
        return { task: info, output: await outputTail(task).catch(() => null) };
      }
      const file = task.agentId ? subagentFile(transcript, sessionId, task.agentId, '.jsonl') : null;
      if (!file || !fs.existsSync(file)) {
        return { task: info, transcript: null };
      }
      let agent = agentCache.get(file);
      if (!agent || !(await agent.update())) {
        agent = new Transcript(file, { sidechain: true });
        await agent.update();
      }
      agentCache.delete(file);
      agentCache.set(file, agent);
      while (agentCache.size > KEEP) {
        agentCache.delete(agentCache.keys().next().value);
      }
      return { task: info, transcript: agent.snapshot(epoch, since) };
    },
  };
}
