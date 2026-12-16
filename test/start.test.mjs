// 在临时的 HOME 里真的启动一次，用假的 claude。检查补丁都对得上、网页能打开、脚本都在。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const freePort = () => new Promise((resolve) => {
  const server = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

test('启动、补丁、网页', { timeout: 60000 }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ui-'));
  const claude = path.join(home, 'claude');
  fs.writeFileSync(claude, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const [port, backendPort] = [await freePort(), await freePort()];
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'hub-ui.mjs'), 'start'], {
    cwd: home,
    env: { HOME: home, PATH: process.env.PATH, HUB_UI_CLAUDE: claude, HUB_UI_PORT: String(port), HUB_UI_BACKEND_PORT: String(backendPort) },
  });
  let log = '';
  child.stdout.on('data', (chunk) => { log += chunk; });
  child.stderr.on('data', (chunk) => { log += chunk; });
  const base = `http://localhost:${port}`;
  try {
    let page = null;
    for (let i = 0; i < 100 && !page && child.exitCode === null; i += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 300); });
      const response = await fetch(base, { headers: { accept: 'text/html' } }).catch(() => null);
      page = response?.ok ? await response.text() : null;
    }
    assert.ok(page, `没能启动：\n${log}`);
    assert.match(page, /<title>Hub UI<\/title>/);

    const scripts = [...page.matchAll(/src="(\/__local\/[\w-]+\.js)"/g)].map((match) => match[1]);
    assert.equal(scripts.length, fs.readdirSync(path.join(ROOT, 'web')).filter((name) => name.endsWith('.js')).length);
    const vendor = ['marked.js', 'purify.js', 'xterm.js', 'xterm.css', 'addon-fit.js'].map((name) => `/__local/vendor/${name}`);
    const entry = /src="(\/assets\/index-[^"]+\?local=[^"]+)"/.exec(page)?.[1];
    assert.ok(entry, '网页主程序的入口没有改成打过补丁的地址');
    for (const url of [...scripts, ...vendor, entry, '/logo.svg', '/manifest.json', '/__local/viewer']) {
      const response = await fetch(base + url);
      assert.equal(response.status, 200, url);
      assert.ok((await response.text()).length > 100, url);
    }

    assert.equal((await fetch(`${base}/__local/tabs`)).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${port}/__local/ui.js`)).status, 200);
    const wrongHost = await new Promise((resolve) => {
      const socket = net.connect(port, '127.0.0.1', () => socket.write('GET / HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n'));
      let text = '';
      socket.on('data', (chunk) => { text += chunk; }).on('close', () => resolve(text));
    });
    assert.match(wrongHost, /^HTTP\/1\.1 403/);

    const missed = log.split('\n').filter((line) => /没找到|本次跳过|还显示原名/.test(line));
    assert.deepEqual(missed, [], '有补丁和 CloudCLI 的代码对不上');
  } finally {
    child.kill();
    await new Promise((resolve) => { child.exitCode === null ? child.once('exit', resolve) : resolve(); });
    fs.rmSync(home, { recursive: true, force: true });
  }
});
