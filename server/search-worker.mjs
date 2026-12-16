// 全局搜索的后台进程（由 search.mjs 启动，各一个）：
//   node search-worker.mjs index   建索引、跟着记录文件增量更新
//   node search-worker.mjs query   回答查询
//
// 对话记录原文件有几十 GB，绝大部分是 base64 图片和请求存档，真正的文字只有几百 MB。这里把文字抽出来放进一个
// SQLite 数据库（~/.hub-ui/search.db，只有本用户能读），之后每次只读文件新增的部分。索引坏了删掉这个文件就会重建。
//
// 两张全文索引，都只记“哪些条目里有”（detail=none），小而快：
//   tri    每三个字符一组，三个字符以上的词用它：先取出每一组都有的条目，再在原文里核对是不是连着的。
//   pairs  中文每两个字一组，加上一两个字母的英文词：中文常用词多是两个字，三字组查不了。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { automaticEvent, describeTool, looksAutomatic, plain, resultText, stripReminders, tagged } from './transcript.mjs';

const VERSION = 1; // 抽取规则变了就加一，索引整个重建
const [, , ROLE, DB_FILE, CLAUDE_DIR] = process.argv;
const PROJECTS = path.join(CLAUDE_DIR, 'projects');
const CHUNK = 4 * 1024 * 1024;
const MAX_LINE = 64 * 1024 * 1024;
const MAX_TEXT = 200 * 1024;
const MAX_INPUT = 8000; // 工具输入
const RESULT_HEAD = 4000; // 工具结果只索引开头和结尾
const RESULT_TAIL = 2000;
const KINDS = ['user', 'assistant', 'memory', 'summary', 'event', 'tool', 'result'];
const KIND = Object.fromEntries(KINDS.map((name, index) => [name, index]));

process.on('disconnect', () => process.exit(0)); // launcher 退出了
const send = (message) => { if (process.connected) { process.send(message); } };

function openDatabase() {
  const db = new DatabaseSync(DB_FILE);
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA mmap_size=1073741824; PRAGMA cache_size=-65536;');
  return db;
}

// ---------- 两字组 ----------
const CJK = '\\u3005-\\u3007\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uac00-\\ud7af\\uf900-\\ufaff';
const CJK_CHAR = new RegExp(`[${CJK}]`);
const MIXED_RUN = new RegExp(`[a-z0-9${CJK}]+`, 'g');

/** 一段文字里所有的两字组（至少一个是中文）、中文结尾的那个字、一两个字母或数字的词。都是小写。 */
function pairsOf(text) {
  const found = new Set();
  for (const [run] of text.toLowerCase().matchAll(MIXED_RUN)) {
    if (run.length <= 2) {
      found.add(run);
    }
    for (let i = 0; i < run.length; i += 1) {
      const first = CJK_CHAR.test(run[i]);
      if (i + 1 < run.length) {
        if (first || CJK_CHAR.test(run[i + 1])) {
          found.add(run[i] + run[i + 1]);
        }
      } else if (first) {
        found.add(run[i]);
      }
    }
  }
  return [...found].join(' ');
}

// ---------- 建索引 ----------
function runIndexer() {
  os.setPriority(0, 10); // 不和正在用的程序抢 CPU
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true, mode: 0o700 });
  let db = openDatabase();
  if (db.prepare('PRAGMA user_version').get().user_version !== VERSION) {
    db.close();
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(DB_FILE + suffix, { force: true });
    }
    fs.closeSync(fs.openSync(DB_FILE, 'w', 0o600));
    db = openDatabase();
    db.exec(`
      CREATE TABLE files (id INTEGER PRIMARY KEY, path TEXT UNIQUE, type TEXT, session TEXT, agent TEXT, cwd TEXT, title TEXT, custom INTEGER DEFAULT 0,
        offset INTEGER DEFAULT 0, mtime REAL DEFAULT 0, last INTEGER DEFAULT 0);
      CREATE TABLE docs (id INTEGER PRIMARY KEY, file INTEGER, kind INTEGER, agent INTEGER, at INTEGER, uuid TEXT, label TEXT);
      CREATE INDEX docs_file ON docs(file, id);
      CREATE TABLE bodies (id INTEGER PRIMARY KEY, text TEXT);
      CREATE VIRTUAL TABLE tri USING fts5(x, content='', contentless_delete=1, detail=none, tokenize='trigram');
      CREATE VIRTUAL TABLE pairs USING fts5(x, content='', contentless_delete=1, detail=none, tokenize="unicode61 remove_diacritics 0");
      PRAGMA user_version=${VERSION};
    `);
  }
  send({ type: 'ready' });

  const sql = {
    files: db.prepare('SELECT * FROM files'),
    addFile: db.prepare('INSERT INTO files (path, type, session, agent) VALUES (?, ?, ?, ?)'),
    saveFile: db.prepare('UPDATE files SET offset=?, mtime=?, cwd=?, title=?, custom=?, last=? WHERE id=?'),
    dropFile: db.prepare('DELETE FROM files WHERE id=?'),
    addDoc: db.prepare('INSERT INTO docs (file, kind, agent, at, uuid, label) VALUES (?, ?, ?, ?, ?, ?)'),
    addBody: db.prepare('INSERT INTO bodies VALUES (?, ?)'),
    addTri: db.prepare('INSERT INTO tri (rowid, x) VALUES (?, ?)'),
    addPairs: db.prepare('INSERT INTO pairs (rowid, x) VALUES (?, ?)'),
  };
  const files = new Map(sql.files.all().map((row) => [row.path, { ...row }]));

  let open = false;
  let pendingBytes = 0;
  const begin = () => { if (!open) { db.exec('BEGIN'); open = true; } };
  const commit = () => { if (open) { db.exec('COMMIT'); open = false; pendingBytes = 0; } };

  function clearDocs(file) {
    begin();
    for (const table of ['tri', 'pairs']) {
      db.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT id FROM docs WHERE file=?)`).run(file.id);
    }
    db.prepare('DELETE FROM bodies WHERE id IN (SELECT id FROM docs WHERE file=?)').run(file.id);
    db.prepare('DELETE FROM docs WHERE file=?').run(file.id);
  }

  function addDoc(file, kind, at, uuid, text, label = null) {
    const body = text.toWellFormed().replace(/\0/g, '').trim();
    if (!body) {
      return;
    }
    begin();
    const id = Number(sql.addDoc.run(file.id, KIND[kind], file.agent ? 1 : 0, at || 0, uuid || null, label).lastInsertRowid);
    sql.addBody.run(id, body);
    sql.addTri.run(id, body);
    sql.addPairs.run(id, pairsOf(body));
    if (kind === 'user' && !file.title && !file.agent && !body.startsWith('/')) { // 还没起标题的：先用第一句话
      file.title = [...body.split('\n').find((line) => line.trim()).trim()].slice(0, 60).join('');
    }
    if (at > (file.last || 0)) {
      file.last = at;
    }
    pendingBytes += body.length;
  }

  const cut = (text) => (text.length > RESULT_HEAD + RESULT_TAIL ? `${text.slice(0, RESULT_HEAD)}\n…\n${text.slice(-RESULT_TAIL)}` : text);

  function addAutomatic(file, at, uuid, text, origin) {
    const event = automaticEvent(text, origin);
    addDoc(file, 'event', at, uuid, [event.summary, event.detail].filter(Boolean).join('\n'), event.label);
  }

  function indexRecord(file, record) {
    const at = Date.parse(record.timestamp) || 0;
    const { uuid } = record;
    if (record.type === 'ai-title' && typeof record.aiTitle === 'string') {
      if (!file.custom) { file.title = record.aiTitle; }
      return;
    }
    if (record.type === 'custom-title' && typeof record.customTitle === 'string') {
      file.title = record.customTitle;
      file.custom = 1;
      return;
    }
    if (!file.cwd && typeof record.cwd === 'string') {
      file.cwd = record.cwd;
    }
    if (record.type === 'attachment') {
      const { attachment } = record;
      if (attachment?.type === 'queued_command' && typeof attachment.prompt === 'string') {
        const automatic = looksAutomatic(attachment.prompt) || (attachment.origin?.kind && attachment.origin.kind !== 'human');
        if (automatic) { addAutomatic(file, at, uuid, attachment.prompt, attachment.origin); } else { addDoc(file, 'user', at, uuid, attachment.prompt.slice(0, MAX_TEXT)); }
      }
      return;
    }
    const content = record.message?.content;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    if (record.type === 'assistant') {
      for (const block of blocks) {
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '(no content)') {
          addDoc(file, 'assistant', at, uuid, block.text.slice(0, MAX_TEXT));
        } else if (block?.type === 'tool_use' && typeof block.name === 'string') {
          const tool = describeTool(block.name, block.input);
          const input = block.input && typeof block.input === 'object' ? block.input : {};
          const full = block.name === 'Bash' ? input.command : block.name === 'Write' ? input.content : block.name === 'Agent' || block.name === 'Task' ? input.prompt : tool.detail;
          addDoc(file, 'tool', at, uuid, `${tool.summary}\n${cut(plain(String(full ?? '')).slice(0, MAX_INPUT * 4)).slice(0, MAX_INPUT)}`, tool.label);
        }
      }
      return;
    }
    if (record.type !== 'user') {
      return;
    }
    for (const block of blocks) {
      if (block?.type === 'tool_result') {
        addDoc(file, 'result', at, uuid, cut(plain(stripReminders(resultText(block.content)))));
      }
    }
    if (record.toolUseResult !== undefined || record.isMeta || (record.isVisibleInTranscriptOnly && !record.isCompactSummary)) {
      return;
    }
    const text = stripReminders(blocks.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n'));
    if (record.isCompactSummary) {
      addDoc(file, 'summary', at, uuid, text.slice(0, MAX_TEXT));
      return;
    }
    const command = tagged(text, 'bash-input');
    const slash = tagged(text, 'command-name');
    if (command !== null) {
      addDoc(file, 'tool', at, uuid, command, '你运行的命令');
    } else if (/<bash-stdout>|<bash-stderr>/.test(text)) {
      addDoc(file, 'result', at, uuid, cut(plain([tagged(text, 'bash-stdout'), tagged(text, 'bash-stderr')].filter(Boolean).join('\n'))));
    } else if (slash !== null) {
      addDoc(file, 'user', at, uuid, `${slash.trim()} ${tagged(text, 'command-args')?.trim() ?? ''}`);
    } else if (/^\s*<local-command-/.test(text)) {
      // /model 之类的输出，没有搜索价值
    } else if (looksAutomatic(text)) {
      addAutomatic(file, at, uuid, text, record.origin);
    } else {
      addDoc(file, 'user', at, uuid, text.slice(0, MAX_TEXT));
    }
  }

  // 一行的类型不在这几种里就不用解析。类型写在最前面的（api-request-blob 等，占很多）直接跳过。
  const WANTED = /^\{"type":"(?:user|assistant|attachment|ai-title|custom-title)"/;
  function indexLine(file, line) {
    if (line.length < 20) {
      return;
    }
    const head = line.toString('latin1', 0, 48);
    if (head.startsWith('{"type":"') && !WANTED.test(head)) {
      return;
    }
    let record;
    try {
      record = JSON.parse(line.toString('utf8'));
    } catch {
      return; // 写坏的行
    }
    try {
      indexRecord(file, record);
    } catch (error) {
      if (error?.code === 'ERR_SQLITE_ERROR') {
        throw error;
      }
      // 没见过的格式，跳过这一行
    }
  }

  const pause = () => new Promise((resolve) => { setImmediate(resolve); });
  const progress = { total: 0, done: 0, initial: false, bytes: 0 };

  /** 读文件新增的整行。 */
  async function indexTranscript(file, stat) {
    if (stat.size < file.offset) { // 被重写了
      clearDocs(file);
      Object.assign(file, { offset: 0, title: null, custom: 0, last: 0 });
    }
    const handle = fs.openSync(file.path, 'r');
    try {
      let position = file.offset;
      let rest = [];
      let restLength = 0;
      const save = () => {
        begin();
        sql.saveFile.run(file.offset, file.mtime, file.cwd ?? null, file.title ?? null, file.custom, file.last || 0, file.id);
      };
      while (position < stat.size) {
        const buffer = Buffer.allocUnsafe(Math.min(CHUNK, stat.size - position));
        const read = fs.readSync(handle, buffer, 0, buffer.length, position);
        if (!read) {
          break;
        }
        const base = position;
        position += read;
        progress.done += read;
        const data = buffer.subarray(0, read);
        let start = 0;
        for (;;) {
          const end = data.indexOf(10, start);
          if (end < 0) {
            break;
          }
          if (restLength < MAX_LINE) {
            indexLine(file, rest.length ? Buffer.concat([...rest, data.subarray(start, end)]) : data.subarray(start, end));
          }
          rest = [];
          restLength = 0;
          start = end + 1;
          file.offset = base + start;
        }
        if (start < read) {
          restLength += read - start;
          if (restLength < MAX_LINE) { rest.push(data.subarray(start)); } else { rest = []; }
        }
        if (pendingBytes > 4e6) {
          save();
          commit();
        }
        await pause();
      }
      file.mtime = stat.mtimeMs;
      save();
    } finally {
      fs.closeSync(handle);
    }
  }

  function indexMemory(file, stat) {
    clearDocs(file);
    const text = fs.readFileSync(file.path, 'utf8').slice(0, MAX_TEXT);
    file.title = /^name:\s*(.+)$/m.exec(text.slice(0, 500))?.[1]?.trim() || path.basename(file.path);
    file.last = 0;
    addDoc(file, 'memory', Math.round(stat.mtimeMs), null, text);
    file.offset = stat.size;
    file.mtime = stat.mtimeMs;
    sql.saveFile.run(file.offset, file.mtime, file.cwd ?? null, file.title, 0, file.last || 0, file.id);
  }

  const list = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

  /** 现在有哪些文件：[{ path, type, session, agent }]。 */
  function discover() {
    const found = [];
    const markdown = (dir, depth = 0) => {
      for (const entry of list(dir)) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory() && depth < 4) { markdown(file, depth + 1); } else if (entry.isFile() && entry.name.endsWith('.md')) { found.push({ path: file, type: 'memory', session: null, agent: null }); }
      }
    };
    const agents = (dir, session, depth = 0) => {
      for (const entry of list(dir)) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory() && depth < 4) { agents(file, session, depth + 1); } else if (entry.isFile() && /^agent-.*\.jsonl$/.test(entry.name)) { found.push({ path: file, type: 'chat', session, agent: entry.name.slice(6, -6) }); }
      }
    };
    for (const project of list(PROJECTS)) {
      if (!project.isDirectory()) {
        continue;
      }
      const dir = path.join(PROJECTS, project.name);
      for (const entry of list(dir)) {
        if (entry.isFile() && entry.name.endsWith('.jsonl')) {
          found.push({ path: path.join(dir, entry.name), type: 'chat', session: entry.name.slice(0, -6), agent: null });
        } else if (entry.isDirectory()) {
          if (entry.name === 'memory') { markdown(path.join(dir, entry.name)); } else { agents(path.join(dir, entry.name, 'subagents'), entry.name); }
        }
      }
    }
    // CLAUDE.md：全局的和各项目自己的，也是记忆
    const roots = new Set([...files.values()].filter((file) => file.cwd && !file.agent).map((file) => file.cwd));
    const notes = [path.join(CLAUDE_DIR, 'CLAUDE.md')];
    for (const root of roots) {
      notes.push(path.join(root, 'CLAUDE.md'), path.join(root, 'CLAUDE.local.md'), path.join(root, '.claude', 'CLAUDE.md'));
    }
    for (const note of new Set(notes)) {
      if (fs.existsSync(note)) { found.push({ path: note, type: 'memory', session: null, agent: null }); }
    }
    return found;
  }

  function report(state) {
    send({ type: 'progress', state, done: progress.done, total: progress.total });
  }

  async function pass() {
    const jobs = [];
    const present = new Set();
    for (const item of discover()) {
      let stat;
      try {
        stat = fs.statSync(item.path);
      } catch {
        continue;
      }
      present.add(item.path);
      const known = files.get(item.path);
      if (!known || (item.type === 'memory' ? known.mtime !== stat.mtimeMs : stat.size !== known.offset && (known.mtime !== stat.mtimeMs || stat.size < known.offset))) {
        jobs.push({ item, stat });
      }
    }
    for (const [name, file] of files) {
      if (!present.has(name)) { // 删掉的对话、记忆不再搜得到
        clearDocs(file);
        sql.dropFile.run(file.id);
        files.delete(name);
      }
    }
    // 记忆最先，然后主对话、子智能体，各自从最近的开始：第一次建索引时常用的先能搜到
    const order = (job) => (job.item.type === 'memory' ? 0 : job.item.agent ? 2 : 1);
    jobs.sort((a, b) => order(a) - order(b) || b.stat.mtimeMs - a.stat.mtimeMs);
    progress.done = 0;
    progress.total = jobs.reduce((sum, { item, stat }) => sum + Math.max(0, stat.size - (files.get(item.path)?.offset ?? 0)), 0);
    const big = progress.total > 200e6;
    let last = 0;
    for (const { item, stat } of jobs) {
      let file = files.get(item.path);
      if (!file) {
        begin();
        const id = Number(sql.addFile.run(item.path, item.type, item.session, item.agent).lastInsertRowid);
        file = { id, ...item, cwd: null, title: null, custom: 0, offset: 0, mtime: 0, last: 0 };
        files.set(item.path, file);
      }
      try {
        if (item.type === 'memory') { indexMemory(file, stat); } else { await indexTranscript(file, stat); }
      } catch (error) {
        if (error?.code === 'ERR_SQLITE_ERROR') {
          throw error;
        }
        console.error('[search]', item.path, error.message);
      }
      if (big && Date.now() - last > 500) {
        last = Date.now();
        report('building');
      }
    }
    commit();
    if (big) { // 大量写入之后合并一次，查起来更快
      report('optimizing');
      db.exec("INSERT INTO tri(tri) VALUES('optimize'); INSERT INTO pairs(pairs) VALUES('optimize'); PRAGMA wal_checkpoint(TRUNCATE);");
    }
    report('idle');
  }

  // 有改动就跟上：系统通知（FSEvents）触发，另外每分钟对一次，防止漏
  let timer = null;
  let running = false;
  let again = false;
  async function run() {
    timer = null;
    if (running) { again = true; return; }
    running = true;
    try {
      await pass();
    } catch (error) {
      console.error('[search] 更新索引失败：', error);
      process.exit(1); // search.mjs 会过一会儿重新启动
    }
    running = false;
    if (again) { again = false; schedule(); }
  }
  const schedule = () => { timer ??= setTimeout(run, 1500); };
  try {
    fs.watch(PROJECTS, { recursive: true }, schedule).on('error', () => {});
  } catch {
    // 不支持就靠定时
  }
  setInterval(schedule, 60_000);
  process.on('message', (message) => { if (message?.type === 'refresh') { schedule(); } });
  void run();
}

// ---------- 查询 ----------
const MAX_TERMS = 8;
const BUDGET_MS = 120; // 核对原文最多花这么久，找到的先给
const SCAN_LIMIT = 40_000; // 索引帮不上的短词（只有标点等）只看最近这么多条

/** 空格分开的每个词都要有；引号里的算一个词。 */
function termsOf(query) {
  const terms = [];
  for (const match of String(query).normalize('NFC').toLowerCase().matchAll(/"([^"]+)"|“([^”]+)”|(\S+)/g)) {
    const term = (match[1] ?? match[2] ?? match[3]).trim();
    if (term && !terms.includes(term)) { terms.push(term); }
  }
  return terms.slice(0, MAX_TERMS);
}

const quote = (value) => `"${value.replace(/"/g, '""')}"`;

/** 一个词用哪张索引查：{ table, match, exact }；exact 是查到的就一定有，不用再核对。都用不上返回 null。 */
function planOf(term) {
  const chars = [...term];
  if (chars.length >= 3) {
    const grams = new Set();
    for (let i = 0; i + 3 <= chars.length && grams.size < 24; i += 1) { grams.add(chars.slice(i, i + 3).join('')); }
    return { table: 'tri', match: [...grams].map(quote).join(' AND '), exact: chars.length === 3 };
  }
  if (chars.length === 2 && chars.some((char) => CJK_CHAR.test(char)) && chars.every((char) => CJK_CHAR.test(char) || /[a-z0-9]/.test(char))) {
    return { table: 'pairs', match: quote(term), exact: true };
  }
  if (chars.length === 1 && CJK_CHAR.test(term)) {
    return { table: 'pairs', match: `${quote(term)}*`, exact: false };
  }
  if (/^[a-z0-9]{1,2}$/.test(term)) { // 当成一个完整的词找，不然几乎每条都有
    return { table: 'pairs', match: quote(term), exact: true };
  }
  return null;
}

const SCOPES = {
  all: null,
  chat: [KIND.user, KIND.assistant, KIND.summary, KIND.event],
  memory: [KIND.memory],
  tools: [KIND.tool, KIND.result],
};

function runQueries() {
  const db = openDatabase();
  db.exec('PRAGMA query_only=ON');
  const bodyOf = db.prepare('SELECT text FROM bodies WHERE id=?');
  const statements = new Map();
  const prepare = (text) => {
    if (!statements.has(text)) { statements.set(text, db.prepare(text)); }
    return statements.get(text);
  };
  const inProject = (cwd, project) => typeof cwd === 'string' && (cwd === project || cwd.startsWith(`${project}/`));

  function snippet(text, terms) {
    const lower = text.toLowerCase();
    let at = -1;
    for (const term of terms) {
      const found = lower.indexOf(term);
      if (found >= 0 && (at < 0 || found < at)) { at = found; }
    }
    const from = Math.max(0, at - 50);
    const piece = text.slice(from, from + 240).replace(/\s+/g, ' ').trim();
    return (from > 0 ? '…' : '') + piece + (from + 240 < text.length ? '…' : '');
  }

  function search({ query, scope = 'all', project = null, limit = 40, perGroup = 3 }) {
    const started = performance.now();
    const terms = termsOf(query);
    if (!terms.length) {
      return { groups: [], titles: [], total: 0, terms };
    }
    const files = new Map(prepare('SELECT id, path, type, session, agent, cwd, title, last FROM files').all().map((row) => [row.id, row]));
    const mains = new Map(); // 会话 ID -> 主对话的文件
    for (const file of files.values()) {
      if (file.type === 'chat' && !file.agent) { mains.set(file.session, file); }
    }
    const cwdOf = (file) => (file.type === 'chat' ? mains.get(file.session)?.cwd ?? file.cwd : null);
    const memoryHome = project ? path.join(PROJECTS, project.replace(/[^A-Za-z0-9]/g, '-'), 'memory') : null;
    const wanted = (file) => !project || (file.type === 'memory'
      ? file.path.startsWith(`${memoryHome}/`) || file.path.startsWith(`${project}/`) : inProject(cwdOf(file), project));

    // 标题里有的会话
    const titles = scope === 'all' || scope === 'chat' ? [...mains.values()]
      .filter((file) => file.title && wanted(file) && terms.every((term) => file.title.toLowerCase().includes(term)))
      .sort((a, b) => b.last - a.last).slice(0, 8)
      .map((file) => ({ session: file.session, title: file.title, cwd: file.cwd, at: file.last })) : [];

    const plans = terms.map((term) => ({ term, plan: planOf(term) }));
    const usable = plans.filter((item) => item.plan);
    const kinds = SCOPES[scope] ?? null;
    const where = usable.map(({ plan }) => `id IN (SELECT rowid FROM ${plan.table} WHERE ${plan.table} MATCH ?)`);
    if (kinds) { where.push(`kind IN (${kinds.join(',')})`); }
    const source = usable.length ? 'docs' : `(SELECT * FROM docs ORDER BY id DESC LIMIT ${SCAN_LIMIT})`;
    const rows = prepare(`SELECT id, file, kind, agent, at FROM ${source} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`)
      .all(...usable.map(({ plan }) => plan.match));
    const candidates = project ? rows.filter((row) => files.has(row.file) && wanted(files.get(row.file))) : rows;

    // 你和 Claude 说的话、记忆排前面，其次是摘要、通知和子智能体说的，最后是工具的输入输出；同一档里新的在前
    const classOf = (row) => (row.kind <= KIND.memory ? (row.agent ? 1 : 0) : row.kind <= KIND.event ? 1 : 2);
    for (const row of candidates) { row.class = classOf(row); }
    candidates.sort((a, b) => a.class - b.class || b.at - a.at);

    const verify = plans.filter(({ plan }) => !plan?.exact).map((item) => item.term);
    const groups = new Map();
    let total = 0;
    let more = false;
    let checked = 0;
    for (const row of candidates) {
      const file = files.get(row.file);
      if (!file) {
        continue; // 刚删掉或刚加进来的
      }
      checked += 1;
      const name = file.type === 'memory' ? file.path : file.session;
      let group = groups.get(name);
      const full = group ? group.hits.length >= perGroup : groups.size >= limit;
      let text = null;
      if (verify.length) {
        if (full && (checked & 31) === 0 && performance.now() - started > BUDGET_MS) {
          more = true;
          break;
        }
        text = bodyOf.get(row.id)?.text ?? '';
        const lower = text.toLowerCase();
        if (!verify.every((term) => lower.includes(term))) {
          continue;
        }
      }
      total += 1;
      if (!group) {
        if (groups.size >= limit) {
          more = true;
          continue;
        }
        const main = file.type === 'memory' ? file : mains.get(file.session) ?? file;
        group = {
          type: file.type, session: file.session, path: file.type === 'memory' ? file.path : null,
          title: main.title ?? null, cwd: main.cwd ?? null, at: file.type === 'memory' ? row.at : main.last || row.at, count: 0, hits: [],
        };
        groups.set(name, group);
      }
      group.count += 1;
      if (group.hits.length < perGroup) {
        text ??= bodyOf.get(row.id)?.text ?? '';
        const label = prepare('SELECT label FROM docs WHERE id=?').get(row.id)?.label ?? null;
        group.hits.push({ id: row.id, kind: KINDS[row.kind], agent: row.agent ? file.agent : null, at: row.at, label, text: snippet(text, terms) });
      }
    }
    return { terms, titles, groups: [...groups.values()], total, more, ms: Math.round(performance.now() - started) };
  }

  /** 一条的前后文：同一个记录文件里挨着的条目，不用打开那个会话。 */
  function around({ id, before = 12, after = 12, max = 6000, project = null }) {
    const row = prepare('SELECT file FROM docs WHERE id=?').get(id);
    const file = row && prepare('SELECT * FROM files WHERE id=?').get(row.file);
    if (!file) {
      return null;
    }
    const main = file.type === 'chat' && file.agent ? prepare("SELECT * FROM files WHERE type='chat' AND session=? AND agent IS NULL").get(file.session) : null;
    const fields = 'docs.id, kind, at, label, text FROM docs JOIN bodies ON bodies.id = docs.id WHERE file=?';
    const earlier = prepare(`SELECT ${fields} AND docs.id < ? ORDER BY docs.id DESC LIMIT ?`).all(row.file, id, before + 1);
    const later = prepare(`SELECT ${fields} AND docs.id >= ? ORDER BY docs.id LIMIT ?`).all(row.file, id, after + 2);
    const items = [...earlier.slice(0, before).reverse(), ...later.slice(0, after + 1)].map((item) => ({
      id: item.id, kind: KINDS[item.kind], at: item.at, label: item.label,
      text: item.text.length > max && file.type !== 'memory' ? `${item.text.slice(0, max)}\n…` : item.text,
    }));
    return {
      type: file.type, session: file.session, agent: file.agent, path: file.path, title: (main ?? file).title, cwd: (main ?? file).cwd,
      items, hasBefore: earlier.length > before, hasAfter: later.length > after + 1,
    };
  }

  const stats = () => ({ docs: prepare('SELECT count(*) AS n FROM docs').get().n, files: prepare('SELECT count(*) AS n FROM files').get().n });

  const handlers = { search, around, stats };
  process.on('message', (message) => {
    const handler = handlers[message?.method];
    if (!handler) {
      return;
    }
    try {
      send({ id: message.id, result: handler(message.params ?? {}) });
    } catch (error) {
      send({ id: message.id, error: error.message });
    }
  });
  send({ type: 'ready' });
}

if (ROLE === 'index') { runIndexer(); } else if (ROLE === 'query') { runQueries(); }
