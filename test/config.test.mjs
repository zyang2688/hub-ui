import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ui-'));
process.env.HUB_UI_DIR = dir;
const { ConfigError, ROOT, displayName, findClaude, loadConfig } = await import('../server/config.mjs');
const write = (value) => fs.writeFileSync(path.join(dir, 'config.json'), typeof value === 'string' ? value : JSON.stringify(value));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('没有设置文件时用默认值，Tailscale 是关的', () => {
  const config = loadConfig({});
  assert.deepEqual([config.port, config.backendPort, config.tailscale.enabled, config.allowedHosts], [4320, 4321, false, []]);
});

test('环境变量优先于设置文件', () => {
  write({ port: 5000 });
  assert.equal(loadConfig({}).port, 5000);
  assert.equal(loadConfig({ HUB_UI_PORT: '6000' }).backendPort, 6001);
});

test('写错的设置给出说明', () => {
  for (const bad of ['{', '[]', { port: 99999 }, { allowedHosts: ['http://x:1'] }, { port: 5000, backendPort: 5000 }]) {
    write(bad);
    assert.throws(() => loadConfig({}), ConfigError);
  }
});

test('名字里不能带会破坏代码的字符', () => {
  write({ name: '我的"<b>\\界面' });
  assert.equal(displayName(), '我的b界面');
  write({});
  assert.equal(displayName(), 'Hub UI');
});

test('找 claude 时跳过自己的包装脚本', () => {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(findClaude(null, { PATH: `${path.join(ROOT, 'bin')}:${bin}` }), path.join(bin, 'claude'));
  assert.equal(findClaude('/不存在/claude'), null);
});
