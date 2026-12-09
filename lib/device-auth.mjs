import { mkdir, open, rename, stat, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const origins = ['https://hackertrip.space', 'https://hackertrip.cn'];
const tokenPattern = /^ht_cli_[A-Za-z0-9_-]{43}$/;
const deviceCodePattern = /^[A-Za-z0-9_-]{43}$/;
const configDir = join(homedir(), '.hackertrip');
const config = join(configDir, 'account.json');

async function command(origin, action, { body, token, path = '/api/account/cli' } = {}) {
  if (!origins.includes(origin)) throw new Error('仅支持 HackerTrip 官方账号服务。');
  const url = new URL(path, origin);
  if (action) url.searchParams.set('action', action);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  const result = await response.json();
  if (!response.ok) {
    const failure = new Error(typeof result.error === 'string' ? result.error : '账号服务暂不可用。');
    failure.code = result.code;
    throw failure;
  }
  return result;
}

async function writeAccount(account) {
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const tmp = join(configDir, '.account-' + randomUUID());
  const handle = await open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(account) + '\n', 'utf8');
    } finally {
      await handle.close();
    }
    await rename(tmp, config);
  } finally {
    await unlink(tmp).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

async function readAccount() {
  const handle = await open(config, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
    if (error.code === 'ENOENT') throw new Error('请先运行 hackertrip login --account。');
    throw error;
  });
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > 4096 || (info.mode & 0o077) !== 0) throw new Error('账号凭据文件权限异常。');
    const account = JSON.parse(await handle.readFile('utf8'));
    if (!origins.includes(account.origin) || !tokenPattern.test(account.token)) throw new Error('账号凭据无效。');
    return account;
  } finally {
    await handle.close();
  }
}

export async function loginAccount(origin = origins[0]) {
  const label = hostname().replace(/[\p{Cc}]/gu, '').slice(0, 80) || 'HackerTrip CLI';
  const start = await command(origin, 'start', { body: { label } });
  if (!deviceCodePattern.test(start.deviceCode) || !/^[A-F0-9]{10}$/.test(start.userCode) ||
      start.verificationUri !== origin + '/auth/cli' || start.expiresIn !== 600 || start.interval !== 5) {
    throw new Error('设备授权响应无效。');
  }
  console.log('设备码 ' + start.userCode + '。打开 ' + start.verificationUri + ' 或小程序「账号绑定 → CLI 设备授权」，核对设备后确认。');
  let interval = start.interval;
  const deadline = Date.now() + start.expiresIn * 1000;
  while (Date.now() + interval * 1000 < deadline) {
    await delay(interval * 1000);
    let authorized;
    try {
      authorized = await command(origin, 'poll', { body: { deviceCode: start.deviceCode } });
    } catch (error) {
      if (error.code === 'AUTHORIZATION_PENDING') continue;
      if (error.code === 'SLOW_DOWN') { interval = Math.min(interval + 5, 60); continue; }
      if (error.name === 'TimeoutError' || error instanceof TypeError) { interval = Math.min(interval * 2, 60); continue; }
      throw error;
    }
    if (!tokenPattern.test(authorized.token) || typeof authorized.userId !== 'string') throw new Error('设备授权响应无效。');
    await writeAccount({ origin, token: authorized.token });
    console.log('已连接 HackerTrip 账号 ' + authorized.userId);
    return;
  }
  throw new Error('设备授权已过期，请重新运行登录命令。');
}

export async function accountWhoami() {
  const account = await readAccount();
  const identity = await command(account.origin, 'identify', { token: account.token });
  console.log('HackerTrip 用户 ID：' + identity.userId);
}

export async function logoutAccount() {
  const account = await readAccount();
  try {
    const result = await command(account.origin, 'revoke', { token: account.token });
    if (!result.revoked) throw new Error('服务器未确认撤销设备。');
  } catch (error) {
    if (error.code !== 'AUTH_REQUIRED') throw error;
  }
  const current = await stat(config).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
  if (current && (await readAccount()).token === account.token) await unlink(config);
  console.log('已退出当前 CLI 账号。');
}

export async function runAccountApplication(action, args) {
  const account = await readAccount();
  return command(account.origin, null, {
    path: '/api/account/cli/applications', body: { ...args, action }, token: account.token,
  });
}
