// 向 Claude Code 本身查两样东西：斜杠命令清单（/__local/commands）和套餐用量（/__local/usage）。
// 用它给 SDK 的控制协议（stream-json 里的 control_request）：临时起一个 `claude -p`，问完就退。
// 不发消息，不调用模型，不耗额度，也不留会话记录。没有常驻的进程，所以 Claude Code 更新后下一次查询就是新版。
// 和标签页一样走 bin/claude，用的是同一个账号和设置。
import { spawn } from 'node:child_process';

const TIMEOUT = 30000;
const COMMANDS_TTL = 10 * 60000;
const USAGE_TTL = 3 * 60000;
const DETAIL_TTL = 5 * 60000;

/** 起一个 claude，依次问 requests（{ subtype, ... }），返回同样顺序的回答；哪个没答上来就是 null。 */
export function askClaude(bin, cwd, requests, { timeout = TIMEOUT, run = spawn, env = process.env } = {}) {
  const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !/^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_PID$|CLAUDE_EFFORT$)/.test(name)));
  return new Promise((resolve, reject) => {
    const child = run(bin, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--no-session-persistence', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'], { cwd, env: clean, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = requests.map(() => undefined);
    let buffer = '';
    let errors = '';
    let finished = false;
    const finish = (error) => {
      if (finished) { return; }
      finished = true;
      clearTimeout(timer);
      child.stdin.destroy();
      child.kill('SIGTERM');
      const hard = setTimeout(() => child.kill('SIGKILL'), 3000);
      hard.unref();
      child.once('exit', () => clearTimeout(hard));
      if (error && answers.every((answer) => !answer)) { reject(error); } else { resolve(answers.map((answer) => answer ?? null)); }
    };
    const timer = setTimeout(() => finish(new Error('Claude 没有及时回答')), timeout);
    child.on('error', finish);
    child.on('exit', () => finish(new Error(errors.trim().split('\n').pop()?.slice(0, 200) || 'Claude 提前退出了')));
    child.stdin.on('error', () => { /* 它先退出了，exit 里会处理 */ });
    child.stderr.setEncoding('utf8').on('data', (text) => { errors = (errors + text).slice(-2000); });
    child.stdout.setEncoding('utf8').on('data', (text) => {
      buffer += text;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        const response = message?.type === 'control_response' ? message.response : null;
        const index = Number(/^q(\d+)$/.exec(response?.request_id ?? '')?.[1] ?? -1);
        if (index in answers) {
          answers[index] = response.subtype === 'success' ? response.response ?? {} : null;
          if (answers.every((answer) => answer !== undefined)) { finish(); }
        }
      }
    });
    requests.forEach((request, index) => child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: `q${index}`, request })}\n`));
  });
}

// 只给网页要用的字段：清单里的内部命令和账号信息不给。
const INTERNAL = new Set(['workflow-launch-exec', 'heapdump', 'design-consent', 'design-revoke', 'extra-usage', 'agents']);
const text = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

export function tidyCommands(answer) {
  const commands = (Array.isArray(answer?.commands) ? answer.commands : [])
    .filter((item) => typeof item?.name === 'string' && /^[\w:.-]+$/.test(item.name) && !item.name.startsWith('__') && !INTERNAL.has(item.name))
    .map((item) => ({
      name: item.name, description: text(item.description, 300), hint: text(item.argumentHint, 200), builtin: item.builtin === true,
      aliases: (Array.isArray(item.aliases) ? item.aliases : []).filter((alias) => typeof alias === 'string'),
    }));
  const models = (Array.isArray(answer?.models) ? answer.models : [])
    .filter((item) => typeof item?.value === 'string')
    .map((item) => ({ value: item.value, name: text(item.displayName, 80), description: text(item.description, 160) }));
  return { commands, models };
}

export function tidyUsage(answer) {
  const limits = answer?.rate_limits;
  return {
    plan: text(answer?.subscription_type, 40),
    available: answer?.rate_limits_available === true && Boolean(limits),
    limits: (Array.isArray(limits?.limits) ? limits.limits : []).filter((item) => Number.isFinite(item?.percent)).map((item) => ({
      kind: text(item.kind, 40), percent: item.percent, resetsAt: text(item.resets_at, 40) || null,
      model: text(item.scope?.model?.display_name, 60) || null,
    })),
    meter: { warning: Number(limits?.meter?.warning) || 75, critical: Number(limits?.meter?.critical) || 90 },
    products: (Array.isArray(limits?.seven_day_breakdown?.rows) ? limits.seven_day_breakdown.rows : [])
      .filter((item) => item?.percent > 0).map((item) => ({ name: text(item.display_name, 60), percent: item.percent })),
    extra: limits?.extra_usage?.is_enabled ? {
      used: limits.extra_usage.used_credits, limit: limits.extra_usage.monthly_limit, currency: text(limits.extra_usage.currency, 8),
      decimals: Number(limits.extra_usage.decimal_places) || 0,
    } : null,
    causes: answer?.behaviors ? Object.fromEntries(['day', 'week'].map((period) => {
      const part = answer.behaviors[period] ?? {};
      const list = (items) => (Array.isArray(items) ? items : []).filter((item) => item?.pct > 0).slice(0, 6);
      return [period, {
        requests: part.request_count ?? 0, sessions: part.session_count ?? 0,
        tips: list(part.recommendations).map((item) => ({ key: text(item.key, 40), percent: item.pct, title: text(item.title, 160), detail: text(item.detail, 160) })),
        groups: [['模型', part.models], ['子智能体', part.agents], ['技能', part.skills], ['插件', part.plugins], ['MCP 服务', part.mcp_servers]]
          .map(([label, items]) => ({ label, items: list(items).map((item) => ({ name: text(item.name, 80), percent: item.pct })) }))
          .filter((group) => group.items.length),
      }];
    })) : null,
  };
}

export function createClaudeInfo({ bin, home, ask = askClaude, now = Date.now }) {
  const cache = new Map(); // key -> { at, value, pending }

  // 有旧的先给旧的，过期了在后面悄悄更新；fresh 时一定等新的。同一样东西同时只问一次。
  function cached(key, ttl, load, fresh) {
    const entry = cache.get(key) ?? { at: 0, value: null, pending: null };
    cache.set(key, entry);
    if (!entry.pending && (fresh || !entry.value || now() - entry.at > ttl)) {
      entry.pending = load().then((value) => { Object.assign(entry, { at: now(), value }); return value; })
        .finally(() => { entry.pending = null; });
      entry.pending.catch(() => { /* 有人等就会收到；只是后台更新失败时留着旧的 */ });
    }
    const wait = fresh || !entry.value ? entry.pending : Promise.resolve(entry.value);
    return wait.then((value) => ({ ...value, at: entry.at }));
  }

  const must = (answer, what) => {
    if (!answer) { throw new Error(`这个版本的 Claude Code 没有给出${what}`); }
    return answer;
  };

  return {
    commands(cwd, fresh = false) {
      return cached(`commands\n${cwd}`, COMMANDS_TTL, async () => tidyCommands(must((await ask(bin, cwd, [{ subtype: 'initialize' }]))[0], '命令清单')), fresh);
    },
    /** detail：连“什么在占用额度”一起查（要扫一遍本机的会话记录，慢一些）。 */
    usage({ fresh = false, detail = false } = {}) {
      const load = async () => {
        const value = tidyUsage(must((await ask(bin, home, [detail ? { subtype: 'get_usage' } : { subtype: 'get_usage', skip_behaviors: true }]))[0], '用量'));
        if (detail) { cache.set('usage', { at: now(), value: { ...value, causes: null }, pending: null }); }
        return value;
      };
      return cached(detail ? 'usage-detail' : 'usage', detail ? DETAIL_TTL : USAGE_TTL, load, fresh);
    },
  };
}
