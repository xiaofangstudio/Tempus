import React, { useEffect, useRef, useState } from 'react';
import type { SecurityStatus } from '../core/tauri';
import { verifyAndUnlock, guardOf, noteFail, MAX_FAILS, COOLDOWN_SEC } from '../core/security';
import { IconLock } from './icons';

/* 打开受密码保护的工程时的解锁框。
 * 不是普通对话框：要显示密码提示、失败次数、连续失败后的冷却，
 * 并且不能用 Esc 随手关掉后又立刻重试来绕过冷却。 */

type Props = {
  projectDir: string;
  projectName: string;
  status: SecurityStatus;
  onUnlocked: () => void;
  onCancel: () => void;
};

export function UnlockDialog({ projectDir, projectName, status, onUnlocked, onCancel }: Props): React.ReactElement {
  const initGuard = guardOf(projectDir);
  const [pw, setPw] = useState('');
  const [err, setErr] = useState(initGuard.cool > 0 ? `已锁定，请等待 ${initGuard.cool} 秒` : '');
  const [fails, setFails] = useState(initGuard.fails);
  const [cool, setCool] = useState(initGuard.cool);
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (cool <= 0) return;
    const t = window.setInterval(() => setCool((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearInterval(t);
  }, [cool]);

  const submit = async (): Promise<void> => {
    if (!pw || busy || cool > 0) return;
    setBusy(true);
    setErr('');
    try {
      const ok = await verifyAndUnlock(projectDir, pw);
      if (ok) {
        onUnlocked();
        return;
      }
      const g = noteFail(projectDir);
      setFails(g.fails);
      setCool(g.cool);
      setPw('');
      inputRef.current?.focus();
      if (g.cool > 0) {
        setErr(`连续输错 ${MAX_FAILS} 次，锁定 ${COOLDOWN_SEC} 秒后再试`);
      } else {
        setErr(`密码不正确，还可尝试 ${Math.max(0, MAX_FAILS - g.fails)} 次`);
      }
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="unlock-screen">
      <div className="unlock-card">
        <div className="unlock-icon"><IconLock size={26} /></div>
        <div className="unlock-title">{projectName || '受保护的工程'}</div>
        <div className="unlock-sub">这个工程设置了密码，先解锁再开始创作。</div>

        <div className="unlock-pw">
          <input
            ref={inputRef}
            className={`dialog-input unlock-input ${err ? 'bad' : ''}`}
            type={show ? 'text' : 'password'}
            value={pw}
            autoComplete="off"
            spellCheck={false}
            placeholder="输入工程密码"
            disabled={cool > 0 || busy}
            onChange={(e) => { setPw(e.target.value); setErr(''); }}
            onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
          />
          <button className="unlock-eye" type="button" onClick={() => setShow((s) => !s)}>
            {show ? '隐藏' : '显示'}
          </button>
        </div>

        {err && <div className="unlock-err">{err}</div>}
        {status.hint && <div className="unlock-hint">密码提示：{status.hint}</div>}

        <div className="unlock-actions">
          <button className="btn ghost" onClick={onCancel} disabled={busy}>返回</button>
          <button className="btn primary" onClick={() => void submit()} disabled={!pw || busy || cool > 0}>
            {busy ? '验证中…' : cool > 0 ? `${cool}s` : '解锁'}
          </button>
        </div>
        <div className="unlock-foot">密码只在本机校验，不会上传</div>
      </div>
    </div>
  );
}
