// 终端托管进程（pty-holder.mjs）的文件位置和读写，launcher、托管进程、客户端共用。
//
// 每个托管进程一个 ID（16 位十六进制），在 ~/.hub-ui/holders/（只有本用户能进）下有：
//   <id>.spec.json  launcher 写的启动参数（命令、目录、大小……），托管进程启动后删掉
//   <id>.json       托管进程写的运行信息（自己和 Claude 的进程号、标签的 key……），退出时删掉
//   <id>.sock       托管进程的本地 socket，客户端从这里连进来
//   <id>.log        托管进程自己的错误（一般是空的）
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.mjs';

export const ID_PATTERN = /^[a-f0-9]{16}$/;

export function holderDir(base = DATA_DIR) {
  return path.join(base, 'holders');
}

export function holderFiles(dir, id) {
  return {
    spec: path.join(dir, `${id}.spec.json`),
    meta: path.join(dir, `${id}.json`),
    sock: path.join(dir, `${id}.sock`),
    log: path.join(dir, `${id}.log`),
  };
}

export function ensureHolderDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}

export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function writeJson(file, value) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
}

export function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** 还在运行的托管进程的运行信息；已经不在的顺手清掉它留下的文件。 */
export function readHolder(dir, id) {
  if (!ID_PATTERN.test(id || '')) {
    return null;
  }
  const files = holderFiles(dir, id);
  const meta = readJson(files.meta);
  if (meta && isAlive(meta.holderPid)) {
    return meta;
  }
  if (meta) {
    removeHolderFiles(dir, id);
  }
  return null;
}

export function removeHolderFiles(dir, id) {
  for (const file of Object.values(holderFiles(dir, id))) {
    try {
      fs.unlinkSync(file);
    } catch {
      // 已经没有了
    }
  }
}

/** 所有还在运行的托管进程。 */
export function listHolders(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const result = [];
  for (const name of names) {
    const match = name.match(/^([a-f0-9]{16})\.json$/);
    const meta = match && readHolder(dir, match[1]);
    if (meta) {
      result.push(meta);
    }
  }
  return result.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
}

/** 让托管进程结束 Claude 并退出（它收到 SIGTERM 会先正常结束 Claude，几秒后还在就强制结束）。 */
export function stopHolder(dir, id) {
  const meta = readHolder(dir, id);
  if (!meta) {
    return false;
  }
  try {
    process.kill(meta.holderPid, 'SIGTERM');
    return true;
  } catch {
    return false;
  }
}
