import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function createAuth(dataDir, initialPassword) {
  const file = path.join(dataDir, 'auth.json');
  const sessions = new Map();
  let failures = [];
  const valid = p => typeof p === 'string' && p.length >= 8 && p.length <= 128;
  const hash = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');
  function persist(password) {
    const salt = crypto.randomBytes(32).toString('hex');
    const next = { salt, hash: hash(password, salt) };
    fs.writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
    return next;
  }
  let saved;
  if (fs.existsSync(file)) {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!/^[a-f0-9]{64}$/.test(saved.salt) || !/^[a-f0-9]{128}$/.test(saved.hash)) throw new Error('密码文件损坏，请从备份恢复 auth.json');
  } else {
    if (!valid(initialPassword)) throw new Error('首次启动请设置 ADMIN_PASSWORD，长度为 8 至 128 字符');
    saved = persist(initialPassword);
  }
  function verify(password) {
    return valid(password) && crypto.timingSafeEqual(Buffer.from(hash(password, saved.salt), 'hex'), Buffer.from(saved.hash, 'hex'));
  }
  function issue() {
    const now = Date.now();
    for (const [key, expires] of sessions) if (expires <= now) sessions.delete(key);
    if (sessions.size >= 100) sessions.delete(sessions.keys().next().value);
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = now + 7 * 24 * 60 * 60 * 1000;
    sessions.set(token, expiresAt);
    return { token, expiresAt };
  }
  function attempt(password) {
    const now = Date.now();
    failures = failures.filter(t => now - t < 60_000);
    if (failures.length >= 10) return 429;
    if (!verify(password)) { failures.push(now); return 401; }
    return 200;
  }
  return {
    login(password) { const status = attempt(password); return status === 200 ? { status, data: issue() } : { status, data: { error: status === 429 ? '尝试过于频繁，请一分钟后重试' : '密码不正确' } }; },
    authenticate(header) { const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : ''; if ((sessions.get(token) || 0) <= Date.now()) { sessions.delete(token); return null; } return token; },
    logout(token) { sessions.delete(token); },
    change(currentPassword, newPassword) {
      const status = attempt(currentPassword);
      if (status !== 200) return { status, data: { error: status === 429 ? '尝试过于频繁，请一分钟后重试' : '当前密码不正确' } };
      if (!valid(newPassword)) return { status: 400, data: { error: '新密码长度须为 8 至 128 字符' } };
      saved = persist(newPassword); sessions.clear(); failures = [];
      return { status: 200, data: issue() };
    }
  };
}
