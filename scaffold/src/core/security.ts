import { api, type SecurityStatus } from './tauri';

/* 工程锁的「本次会话」状态。
 *
 * 只放内存，不写 localStorage / sessionStorage：
 * 关掉软件就重新验证，符合「工程密码」的直觉；一次会话里打开同一个工程
 * 不会反复弹框。这里只记「已解锁」布尔，不保存密码明文。 */

const unlocked = new Set<string>();

/** 连续输错的冷却：放在模块级，关掉解锁框再打开也绕不过去 */
type Guard = { fails: number; until: number };
const guards = new Map<string, Guard>();

export const MAX_FAILS = 5;
export const COOLDOWN_SEC = 30;

const key = (dir: string): string => dir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

export function guardOf(dir: string): { fails: number; cool: number } {
  const g = guards.get(key(dir));
  if (!g) return { fails: 0, cool: 0 };
  const cool = g.until > Date.now() ? Math.ceil((g.until - Date.now()) / 1000) : 0;
  return { fails: g.fails, cool };
}

export function noteFail(dir: string): { fails: number; cool: number } {
  const k = key(dir);
  const g = guards.get(k) ?? { fails: 0, until: 0 };
  g.fails += 1;
  if (g.fails >= MAX_FAILS) g.until = Date.now() + COOLDOWN_SEC * 1000;
  guards.set(k, g);
  return guardOf(dir);
}

export function clearGuard(dir: string): void {
  guards.delete(key(dir));
}

export function isUnlocked(dir: string): boolean {
  return unlocked.has(key(dir));
}

export function markUnlocked(dir: string): void {
  unlocked.add(key(dir));
}

export function lockSession(dir: string): void {
  unlocked.delete(key(dir));
}

/** 这个工程打开前是否需要密码（没设锁 / 关掉打开验证 / 本会话已验证 → 不需要） */
export function needsUnlock(status: SecurityStatus, dir: string): boolean {
  return status.enabled && status.requireOnOpen && !isUnlocked(dir);
}

/** 校验密码，成功后记进本会话；失败返回 false。 */
export async function verifyAndUnlock(dir: string, password: string): Promise<boolean> {
  const ok = await api.lockVerify(dir, password);
  if (ok) {
    clearGuard(dir);
    markUnlocked(dir);
  }
  return ok;
}
