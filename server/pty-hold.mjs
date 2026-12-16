// launcher 这边的托管进程管理：让标签里的 Claude 在 launcher 重启后继续运行，重启后自动接回。见 pty-holder.mjs。
//
// - holdCommand：CloudCLI 要为标签启动 Claude 时，把命令换成 pty-client.mjs。客户端启动托管进程，
//   真正的 Claude 在托管进程里运行。只换 Claude 终端，普通 Shell 不变。
// - releaseHolder：Bypass 切换等需要真的重启 Claude 时，先让旧的托管进程结束它的 Claude。
// - adoptHolders：launcher 启动时，把还在运行的托管进程按原来的 key 放回 CloudCLI 的终端表：
//   为每个开一个终端跑 pty-client.mjs 连上去，像 CloudCLI 自己开的终端一样转发输出。
//   标签随之出现，网页连上时走 CloudCLI 原有的“接回已有终端”。
import crypto from 'node:crypto';
import path from 'node:path';
import { ensureHolderDir, holderDir, holderFiles, listHolders, stopHolder, writeJson } from './holder-files.mjs';
import { adoptPty, holderOf, isClaudePty, setHolder } from './shell-follow.mjs';
import { trackPty } from './shell-redraw.mjs';
import { watchExit } from './tabs.mjs';

const shq = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;
const MAX_BUFFER = 5000; // 和 CloudCLI 一样

// extend(id, key, data)：给 claude 启动命令加参数，返回 { flags, openedBy, title }（见 session-tool.mjs）；没有就照原样。
export function createHolds({ appRoot, here, nodePath = process.execPath, dir = holderDir(), extend = null }) {
  const client = path.join(here, 'pty-client.mjs');

  /** 返回替换后的命令；不是 Claude 终端返回 null（照原样运行）。 */
  function holdCommand(key, command, data, cwd) {
    if (!key || !isClaudePty(key) || typeof command !== 'string' || !command) {
      return null;
    }
    try {
      ensureHolderDir(dir);
      const id = crypto.randomBytes(8).toString('hex');
      const size = (value, fallback) => (Number.isInteger(Number(value)) && Number(value) > 1 ? Number(value) : fallback);
      const extra = (/^claude(\s|$)/.test(command) && extend?.(id, key, data)) || null;
      writeJson(holderFiles(dir, id).spec, {
        key,
        command: command + (extra?.flags ?? ''),
        bypass: /(^|\s)--dangerously-skip-permissions(\s|$)/.test(command), // 关掉项目后恢复时照样带上（见 workspace-snapshots.mjs）
        openedBy: extra?.openedBy ?? null,
        title: extra?.title ?? null,
        cwd,
        projectPath: typeof data?.projectPath === 'string' ? data.projectPath : cwd,
        sessionId: typeof data?.sessionId === 'string' ? data.sessionId : null,
        cols: size(data?.cols, 80),
        rows: size(data?.rows, 24),
        appRoot,
        createdAt: Date.now(),
      });
      setHolder(key, id);
      return `exec ${shq(nodePath)} ${shq(client)} ${shq(dir)} ${shq(id)}`;
    } catch (error) {
      console.error('[pty-hold] 不能交给托管进程，照原样运行：', error.message);
      return null;
    }
  }

  function releaseHolder(key) {
    const id = holderOf(key);
    if (id) {
      stopHolder(dir, id);
    }
  }

  /** map 是 CloudCLI 的终端表，spawnPty 是 node-pty 的 spawn。返回接回的个数。 */
  function adoptHolders(map, spawnPty) {
    let adopted = 0;
    for (const meta of listHolders(dir)) {
      if (typeof meta.key !== 'string' || !meta.key || map.has(meta.key)) {
        continue;
      }
      let pty;
      try {
        pty = spawnPty(nodePath, [client, dir, meta.id], {
          name: 'xterm-256color',
          cols: meta.cols || 80,
          rows: meta.rows || 24,
          cwd: meta.cwd || process.cwd(),
          env: process.env,
        });
      } catch (error) {
        console.error('[pty-hold] 接回失败：', meta.key, error.message);
        continue;
      }
      const key = meta.key;
      const entry = {
        pty, ws: null, buffer: [], timeoutId: null,
        projectPath: meta.projectPath, sessionId: meta.sessionId, claudeColorScheme: null,
      };
      adoptPty(key, { wanted: meta.sessionId, holder: meta.id });
      map.set(key, entry);
      trackPty(pty);
      watchExit(pty);
      const open = () => entry.ws && entry.ws.readyState === 1;
      pty.onData((data) => {
        if (map.get(key) !== entry) {
          return;
        }
        if (entry.buffer.length >= MAX_BUFFER) {
          entry.buffer.shift();
        }
        entry.buffer.push(data);
        if (open()) {
          entry.ws.send(JSON.stringify({ type: 'output', data }));
        }
      });
      pty.onExit(({ exitCode, signal }) => {
        if (map.get(key) !== entry) {
          return;
        }
        if (open()) {
          entry.ws.send(JSON.stringify({
            type: 'output',
            data: `\r\n\x1b[33mProcess exited with code ${exitCode}${signal != null ? ` (${signal})` : ''}\x1b[0m\r\n`,
          }));
        }
        map.delete(key);
      });
      adopted += 1;
    }
    return adopted;
  }

  return { holdCommand, releaseHolder, adoptHolders, dir };
}
