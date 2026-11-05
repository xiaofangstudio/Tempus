import React, { useEffect, useRef, useState } from 'react';
import type { RenderProgress } from '../core/types';
import { api } from '../core/tauri';
import { IconLayers } from './icons';

/* 渲染进度条：一处实现，三处复用（顶栏 / 状态栏 / 导出弹窗 / 序列器）。
 * 后端已经把 n 路并行汇总成整条片子的 frame/total，所以这里永远不会百分比乱跳。 */

export function fmtDuration(sec?: number | null): string {
  if (sec == null || !isFinite(sec) || sec < 0) return '—';
  const s = Math.round(sec);
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分 ${String(s % 60).padStart(2, '0')} 秒`;
  return `${Math.floor(m / 60)} 时 ${String(m % 60).padStart(2, '0')} 分`;
}

type Props = {
  p: RenderProgress | null;
  /** mini = 顶栏小胶囊；rail = 状态栏细条；full = 弹窗内完整面板 */
  variant?: 'mini' | 'rail' | 'full';
  fps?: number;
  /** 额外文字（序列器的「第 2/5 段」之类） */
  note?: string;
  onCancel?: () => void;
};

export function RenderBar({ p, variant = 'full', fps, note, onCancel }: Props) {
  const [open, setOpen] = useState(false);
  const [seenDone, setSeenDone] = useState(false);
  const lastDone = useRef(false);

  useEffect(() => {
    if (p?.done && !lastDone.current) {
      setSeenDone(true);
      const t = window.setTimeout(() => setSeenDone(false), 9000);
      lastDone.current = true;
      return () => window.clearTimeout(t);
    }
    if (!p?.done) lastDone.current = false;
  }, [p?.done]);

  if (!p) return null;
  const total = Math.max(1, p.total || 1);
  const pct = Math.max(0, Math.min(100, Math.round((p.frame / total) * 100)));
  const failed = !!p.error;
  const done = !!p.done;
  const active = !done && p.total > 0;
  const speed = p.speed ?? 0;
  const realtime = fps && speed > 0 ? speed / fps : 0;
  const stage = p.stage || (failed ? '失败' : done ? '完成' : '渲染中');
  const cancel = onCancel ?? (() => { void api.renderCancel(); });

  const stats = (
    <span className="rb-stats mono">
      {active && speed > 0 && (
        <>
          <b>{speed.toFixed(1)}</b> 帧/秒
          {realtime > 0 && <span className="rb-mute"> · {realtime.toFixed(1)}× 实时</span>}
          {p.etaSec != null && <span className="rb-mute"> · 剩余 {fmtDuration(p.etaSec)}</span>}
        </>
      )}
      {active && speed <= 0 && <span className="rb-mute">正在启动浏览器…</span>}
      {done && !failed && <span className="rb-ok">✓ 完成 · 用时 {fmtDuration(p.elapsedSec)}</span>}
      {failed && <span className="rb-bad">✗ {p.error}</span>}
    </span>
  );

  /* 每一路的进度条：用户能直接看见「并行」确实在同时跑 */
  const segs = p.segments && p.segments.length > 1 && (
    <div className="rb-segs" title="每一路并行渲染的实时进度">
      {p.segments.map((s) => (
        <div className="rb-seg" key={s.route}>
          <div className="rb-seg-fill" style={{ width: `${Math.min(100, (s.done / Math.max(1, s.total)) * 100)}%` }} />
          <span className="rb-seg-label mono">{s.route + 1}</span>
        </div>
      ))}
    </div>
  );

  if (variant === 'mini') {
    if (!active && !seenDone) return null;
    return (
      <div className={`rb rb-mini ${failed ? 'bad' : ''}`} title={`${stage} · ${p.frame}/${p.total} 帧${p.routes ? ` · ${p.routes} 路并行` : ''}`}>
        <span className="rb-mini-track"><i style={{ width: `${pct}%` }} /></span>
        <span className="rb-mini-txt mono">{failed ? '失败' : done ? '完成' : `${pct}%`}</span>
        {active && speed > 0 && <span className="rb-mute mono rb-mini-speed">{speed.toFixed(0)} f/s</span>}
        {p.routes && p.routes > 1 && <span className="rb-routes mono" title={`${p.routes} 路并行`}><IconLayers size={11} />{p.routes}</span>}
      </div>
    );
  }

  if (variant === 'rail') {
    if (!active && !seenDone) return null;
    return (
      <div className={`rb rb-rail ${failed ? 'bad' : ''}`}>
        <span className="rb-rail-name">{note || stage}</span>
        <span className="rb-rail-track"><i style={{ width: `${pct}%` }} /></span>
        <span className="rb-rail-pct mono">{pct}%</span>
        {stats}
        {active && <button className="rb-cancel" onClick={cancel} title="取消渲染">取消</button>}
        {p.segments && p.segments.length > 1 && (
          <button className="rb-x" onClick={() => setOpen((v) => !v)} title="展开/收起各路进度">
            {open ? '收起' : '各路'}
          </button>
        )}
        {open && segs && <div className="rb-pop">{segs}</div>}
      </div>
    );
  }

  return (
    <div className={`rb rb-full ${failed ? 'bad' : ''}`}>
      <div className="rb-head">
        <span className="rb-stage">
          {note && <span className="rb-note">{note} · </span>}
          {stage}
          {p.routes && p.routes > 1 && <span className="rb-chip">{p.routes} 路并行</span>}
        </span>
        <span className="rb-pct mono">{pct}%</span>
      </div>
      <div className="rb-track"><div className="rb-fill" style={{ width: `${pct}%` }} /></div>
      {segs}
      <div className="rb-line">
        <span className="rb-mute mono">{p.frame} / {p.total} 帧</span>
        <div style={{ flex: 1 }} />
        {stats}
        {active && <button className="btn small" onClick={cancel}>取消渲染</button>}
      </div>
    </div>
  );
}
