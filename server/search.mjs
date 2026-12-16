// 全局搜索：所有对话（包括子智能体）和记忆。索引和查询各在一个单独的进程里（见 search-worker.mjs），
// 建索引再忙也不影响网页和终端。launcher 退出时它们跟着退出。
import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_DIR } from './config.mjs';
import { fileURLToPath } from 'node:url';

const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'search-worker.mjs');
const RETRY_MS = 30_000;
const TIMEOUT_MS = 15_000;

export function createSearch({ dbFile, claudeDir = CLAUDE_DIR }) {
  let indexer = null;
  let reader = null;
  let nextId = 1;
  const waiting = new Map(); // 请求 ID -> { resolve, reject, timer }
  let progress = { state: 'starting', done: 0, total: 0 };

  function start(role, onMessage, onExit) {
    const child = fork(WORKER, [role, dbFile, fs.realpathSync(claudeDir)], {
      execArgv: ['--disable-warning=ExperimentalWarning', '--max-old-space-size=4096'], stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    child.on('message', onMessage);
    child.on('error', (error) => console.error('[search]', error.message));
    child.on('exit', () => {
      onExit();
      setTimeout(() => { if (role === 'index') { startIndexer(); } else { startReader(); } }, RETRY_MS).unref();
    });
    return child;
  }

  function startReader() {
    if (reader) {
      return;
    }
    reader = start('query', (message) => {
      const request = waiting.get(message.id);
      if (!request) {
        return;
      }
      waiting.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) { request.reject(new Error(message.error)); } else { request.resolve(message.result); }
    }, () => {
      reader = null;
      for (const request of waiting.values()) {
        clearTimeout(request.timer);
        request.reject(new Error('搜索进程退出了，过一会儿再试'));
      }
      waiting.clear();
    });
  }

  function startIndexer() {
    indexer = start('index', (message) => {
      if (message.type === 'ready') { startReader(); } else if (message.type === 'progress') { progress = { state: message.state, done: message.done, total: message.total }; }
    }, () => {
      indexer = null;
      progress = { state: 'stopped', done: 0, total: 0 };
    });
  }

  function ask(method, params) {
    if (!reader?.connected) {
      return Promise.reject(new Error('搜索还没准备好，过几秒再试'));
    }
    return new Promise((resolve, reject) => {
      const id = nextId;
      nextId += 1;
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error('搜索超时')); }, TIMEOUT_MS);
      waiting.set(id, { resolve, reject, timer });
      reader.send({ id, method, params });
    });
  }

  try {
    startIndexer();
  } catch (error) {
    console.error('[search] 没能启动：', error.message);
  }
  return {
    search: (params) => ask('search', params),
    around: (params) => ask('around', params),
    stats: () => ask('stats', {}),
    progress: () => progress,
  };
}
