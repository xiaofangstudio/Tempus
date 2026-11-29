import React, { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { CompInfo } from '../core/types';
import { ratioLabel } from '../core/frame';
import { AudioScope, type ScopeFile } from './AudioScope';
import { IconPlay, IconPause, IconLoop, IconStepBack, IconStepFwd, IconPrev, IconNext, IconZoomIn, IconZoomOut, IconFit, IconFocus, IconClose, IconVolume, IconVolumeMute, IconCamera } from '../ui/icons';

/* 双监视器：上面是画面监视器（iframe srcdoc 实时渲染，尺寸随合成画幅），
 * 下面是音频示波器（长条、无画幅比例、真实波形）。两者共用同一个播放头。 */

export type PreviewHandle = {
  seek: (frame: number) => void;
  getWindow: () => Window | null;
  setPlaying: (p: boolean) => void;
};

type Props = {
  srcDoc: string;
  reloadKey: number;
  /** AI 实况每次改动 +1：预览强制回到「适应窗口」，避免停在 1:1 只看得到画幅一角 */
  autoFitKey?: number;
  onReady: () => void;
  frame: number;
  playing: boolean;
  loop: boolean;
  comp: CompInfo | null;
  audioFiles: ScopeFile[];
  /** 预览里加载失败的音频路径（iframe 上报） */
  audioFailed?: string[];
  onTogglePlay: () => void;
  onStep: (d: number) => void;
  onSeek: (f: number) => void;
  onToggleLoop: () => void;
  /** 导出当前帧 PNG（无头 Edge 无损截一张） */
  onStill?: () => void;
  stillBusy?: boolean;
};

function timecode(frame: number, fps: number): string {
  const totalSec = frame / fps;
  const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const ss = String(Math.floor(totalSec % 60)).padStart(2, '0');
  const ff = String(frame % fps).padStart(2, '0');
  return `${mm}:${ss}:${ff}`;
}

export const PreviewPane = forwardRef<PreviewHandle, Props>(function PreviewPane(
  { srcDoc, onReady, frame, playing, loop, comp, audioFiles, audioFailed, onTogglePlay, onStep, onSeek, onToggleLoop, onStill, stillBusy, autoFitKey }, ref
) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  /* fit = 适应窗口；actual = 100% 实际像素（1920 宽就是屏幕上 1920 个像素点）；manual = 手动缩放 */
  const [mode, setMode] = useState<'fit' | 'manual' | 'actual'>('fit');
  const [manual, setManual] = useState(1);

  /* AI 每次改完都回到「适应窗口」：1:1 在窄监视器里只会露出 16:9 的一个角，
   * 用户要的是整块画面跟着改动走，而不是趴在像素级视图里找变化。 */
  useEffect(() => {
    if (autoFitKey && autoFitKey > 0) setMode('fit');
  }, [autoFitKey]);
  /* 每次重编译（手改草稿或 AI 写入）都从 1:1 退回适应窗口：
   * 窄监视器里 100% 只看得见 16:9 的一个角，改完等于没看见。手动滚轮缩放不打扰。 */
  useEffect(() => {
    if (!srcDoc) return;
    setMode((m) => (m === 'actual' ? 'fit' : m));
  }, [srcDoc]);
  const [focus, setFocus] = useState(false);
  const srcDocRef = useRef(srcDoc);
  srcDocRef.current = srcDoc;

  /* 预览主音量：存本地，重载后自动重放（用户代码里的 volume 是相对值，不受影响） */
  const [vol, setVol] = useState(() => {
    const v = Number(localStorage.getItem('tempus.masterVol') ?? '1');
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
  });
  const volRef = useRef(vol);
  volRef.current = vol;

  const applyVol = (): void => {
    try {
      const w = iframeRef.current?.contentWindow as any;
      w?.__setMasterVolume?.(volRef.current);
    } catch { /* 未就绪 */ }
  };

  useEffect(() => {
    applyVol();
    try { localStorage.setItem('tempus.masterVol', String(vol)); } catch { /* 忽略 */ }
  }, [vol]);

  useImperativeHandle(ref, () => ({
    seek: (f: number) => {
      try {
        const w = iframeRef.current?.contentWindow as any;
        if (w && typeof w.__seek === 'function') w.__seek(f);
      } catch { /* 未就绪 */ }
    },
    getWindow: () => iframeRef.current?.contentWindow ?? null,
    setPlaying: (p: boolean) => {
      try {
        const w = iframeRef.current?.contentWindow as any;
        if (w && typeof w.__setPlaying === 'function') w.__setPlaying(p);
      } catch { /* 未就绪 */ }
    }
  }));

  /* 播放状态透传给运行时，音频据此决定「自己走」还是「跟随 seek」 */
  useEffect(() => {
    const w = iframeRef.current?.contentWindow as any;
    try {
      if (w && typeof w.__setPlaying === 'function') w.__setPlaying(playing);
    } catch { /* 未就绪 */ }
  }, [playing]);

  /* srcDoc 变化 → iframe 重载 → load 后回调。
   * 用 JSX onLoad 而不是 effect 里 addEventListener：首屏文档可能在上一个 effect
   * 执行前就 load 完（内联文档极快），错过事件就永远读不到合成、帧数停在 0/0。 */
  const handleIframeLoad = (): void => {
    onReady();
    applyVol();
  };

  /* 舞台尺寸跟踪 */
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    /* ResizeObserver 回调里同步 setState 会再次改布局，浏览器就会报
     * “ResizeObserver loop completed with undelivered notifications”。
     * 统一挪到下一帧再量，既躲开这个循环，也让首帧布局稳定后再定缩放。 */
    let raf = 0;
    const schedule = (): void => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setStageSize({ w: el.clientWidth, h: el.clientHeight });
      });
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    schedule();
    return () => { if (raf) cancelAnimationFrame(raf); ro.disconnect(); };
  }, []);

  /* 专注模式下 Esc 退出 */
  useEffect(() => {
    if (!focus) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setFocus(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focus]);

  /* M = 预览静音 / 取消静音（在编辑器里打字时不抢） */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.code !== 'KeyM' || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (t?.closest?.('.monaco-editor')) return;
      e.preventDefault();
      setVol((v) => (v === 0 ? 1 : 0));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const pad = focus ? 48 : 28;
  const fitScale = comp && stageSize.w > 0
    ? Math.min((stageSize.w - pad) / comp.width, (stageSize.h - pad) / comp.height, 1.5)
    /* 还没量到舞台尺寸时绝不能按 1:1 画：那会在窄监视器里只露出 16:9 的一个角。
     * 先给一个极小的占位比例，等 ResizeObserver 量到真实尺寸再正常适应。 */
    : 0.05;
  /* 等比这条不能破：宽高用同一个 scale，画面永远不被拉扁 */
  const rawScale = mode === 'fit' ? Math.max(0.02, fitScale) : mode === 'actual' ? 1 : manual;
  const scale = rawScale;
  const pct = Math.round(scale * 100);
  /* comp 还没到时也要有真实尺寸，否则外框 0×0、画面直接不显示 */
  const cw = comp?.width ?? 1280;
  const ch = comp?.height ?? 720;
  /* 标签上把"真实像素"摆出来：所见即所得，不再让人猜缩放了多少 */
  const shownW = Math.round(cw * scale);
  const shownH = Math.round(ch * scale);
  const zoomTitle = comp
    ? `画幅 ${comp.width}×${comp.height}（${ratioLabel(comp.width, comp.height)}）· 当前显示 ${shownW}×${shownH}\n点击标签回到「适应窗口」，点 100% 看真实像素`
    : '缩放';

  const zoomStep = (dir: 1 | -1): void => {
    const cur = mode === 'fit' ? fitScale : mode === 'actual' ? 1 : manual;
    const next = Math.min(4, Math.max(0.05, Math.round(cur * (dir > 0 ? 1.2 : 1 / 1.2) * 100) / 100));
    setManual(next);
    setMode('manual');
  };

  /* Ctrl/⌘ + 滚轮缩放：必须用原生监听（React 的 onWheel 是 passive，preventDefault 无效）。
   * 缩放基准放进 ref，避免每次缩放都重挂监听器。 */
  const zoomRef = useRef({ fit: fitScale, manual, mode });
  zoomRef.current = { fit: fitScale, manual, mode };

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const st = zoomRef.current;
      const cur = st.mode === 'fit' ? st.fit : st.mode === 'actual' ? 1 : st.manual;
      const dir = e.deltaY < 0 ? 1 : -1;
      const next = Math.min(4, Math.max(0.05,
        Math.round(cur * (dir > 0 ? 1.12 : 1 / 1.12) * 100) / 100));
      setManual(next);
      setMode('manual');
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const btn = (el: React.ReactNode, active: boolean, title: string, onClick: () => void, keyName?: string): React.ReactNode => (
    <button className={`icon-btn ${active ? 'active' : ''}`} onClick={onClick} title={title} key={keyName}>
      {el}
    </button>
  );

  return (
    <div className={`preview-wrap ${focus ? 'focus' : ''}`}>
      <div className="preview-stage" ref={stageRef}>
        {srcDoc
          /* 外层盒子的尺寸 = 缩放后的真实显示尺寸，iframe 用 top-left 原点缩放进去。
           * 这样 100% 档下布局尺寸就是真实像素，溢出时滚动条也准 —— 之前 iframe 的
           * 布局盒永远等于画幅尺寸，滚动与"实际多大"都对不上。 */
          ? <div className="pv-frame" style={{ width: shownW, height: shownH }}>
              <iframe ref={iframeRef} title="预览" style={{
                width: cw, height: ch,
                border: 'none', background: '#000',
                transform: `scale(${scale})`, transformOrigin: 'top left',
                outline: 'none'
              }} srcDoc={srcDoc} onLoad={handleIframeLoad} sandbox="allow-scripts allow-same-origin" />
            </div>
          : <div className="preview-empty">
              <IconPlay size={30} />
              <span>编译完成后在此预览</span>
            </div>}
        {focus && (
          <button className="icon-btn" style={{ position: 'absolute', top: 12, right: 12, background: 'rgba(255,255,255,.08)', color: '#aab4c2' }}
            title="退出专注模式（Esc）" onClick={() => setFocus(false)}>
            <IconClose size={15} />
          </button>
        )}
      </div>
      <div className="preview-controls">
        {btn(<IconPrev size={15} />, false, '回到第一帧', () => onSeek(0), 'first')}
        {btn(<IconStepBack size={16} />, false, '上一帧（←）', () => onStep(-1), 'sb')}
        {btn(playing ? <IconPause size={16} /> : <IconPlay size={16} />, playing, '播放/暂停（空格）', onTogglePlay, 'play')}
        {btn(<IconStepFwd size={16} />, false, '下一帧（→）', () => onStep(1), 'sf')}
        {btn(<IconNext size={15} />, false, '跳到最后一帧', () => onSeek((comp?.durationInFrames ?? 1) - 1), 'last')}
        {btn(<IconLoop size={15} />, loop, '循环播放', onToggleLoop, 'loop')}
        <div className="vline" />
        {btn(<IconZoomOut size={15} />, false, '缩小', () => zoomStep(-1), 'zo')}
        <span className="zoom-label" title={zoomTitle} style={{ cursor: 'pointer' }}
          onClick={() => setMode('fit')}>{mode === 'fit' ? '适应' : `${pct}%`}</span>
        {btn(<IconZoomIn size={15} />, false, '放大', () => zoomStep(1), 'zi')}
        {btn(<IconFit size={14} />, mode === 'fit', '适应窗口', () => setMode('fit'), 'fit')}
        <button
          className={`zoom-actual ${mode === 'actual' ? 'active' : ''}`}
          title="按实际像素 1:1 显示（1920 宽就是屏幕上 1920 个像素点）"
          onClick={() => setMode('actual')}
        >100%</button>
        {comp && <span className="zoom-dim mono" title={zoomTitle}>{comp.width}×{comp.height} · {ratioLabel(comp.width, comp.height)}</span>}
        {onStill && (
          <button className="icon-btn" title="导出当前帧 PNG（无损）" disabled={stillBusy || !comp} onClick={onStill}>
            <IconCamera size={15} />
          </button>
        )}
        <div style={{ flex: 1 }} />
        {btn(<IconFocus size={14} />, focus, '专注模式（Esc 退出）', () => setFocus((v) => !v), 'focus')}
        <div className="vline" />
        <button
          className={`icon-btn ${vol === 0 ? 'active' : ''}`}
          title={vol === 0 ? '取消静音（M）' : '静音预览（M）'}
          onClick={() => setVol(vol === 0 ? 1 : 0)}
        >
          {vol === 0 ? <IconVolumeMute size={15} /> : <IconVolume size={15} />}
        </button>
        <input
          type="range" className="vol-slider" min={0} max={100} step={1}
          value={Math.round(vol * 100)}
          title={`预览音量 ${Math.round(vol * 100)}%`}
          onChange={(e) => setVol(Number(e.target.value) / 100)}
        />
        <div className="vline" />
        <span className="tc mono">帧 {frame} / {comp?.durationInFrames ?? 0} · {timecode(frame, comp?.fps ?? 30)}</span>
      </div>
      {/* 第二个监视器：音频示波器（长条，始终可见） */}
      <AudioScope
        files={audioFiles}
        failed={audioFailed}
        fps={comp?.fps ?? 30}
        durationFrames={comp?.durationInFrames ?? 0}
        frame={frame}
        onSeek={onSeek}
      />
    </div>
  );
});
