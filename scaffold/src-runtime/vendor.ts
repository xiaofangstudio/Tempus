/* Tempus 运行时：确定性逐帧渲染核心。
 * 每一帧都是时间 t 的纯函数；无跨帧状态、无随机数。
 * 该文件被 vite.render.config.ts 打成 IIFE（vendor.js），
 * 与用户代码共同注入预览 iframe 与无头渲染页。 */

import * as ReactNS from 'react';
import * as ReactDOMNS from 'react-dom';
import * as ReactDOMClientNS from 'react-dom/client';
import * as ThreeNS from 'three';

/* 注入层：用户代码经 esbuild 虚拟模块访问 window.KV.React / ReactDOM / Three。
 * 必须在本文件顶部先挂载，下文的运行时才能取到引用。 */
(window as any).KV = {
  React: ReactNS,
  ReactDOM: Object.assign({}, ReactDOMNS, ReactDOMClientNS),
  Three: ThreeNS
};

type Comp = {
  id: string;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  component: (props: { frame: number }) => any;
};

const comps: Comp[] = [];
let marks: { t: number; label: string }[] = [];
let currentId: string | null = null;

export function registerComposition(def: Comp): void {
  const i = comps.findIndex((c) => c.id === def.id);
  if (i >= 0) comps[i] = def; else comps.push(def);
}

export function listCompositions(): { id: string; width: number; height: number; fps: number; durationInFrames: number }[] {
  return comps.map(({ id, width, height, fps, durationInFrames }) => ({ id, width, height, fps, durationInFrames }));
}

export function mark(t: number, label: string): void {
  // 组件体内每帧都会执行，同一 (t,label) 只登记一次
  if (marks.some((m) => m.t === t && m.label === label)) return;
  marks.push({ t, label });
}

export function getMarks(): { t: number; label: string }[] {
  return marks;
}

/* ---------- 插值与弹簧 ---------- */

/* 三次贝塞尔缓动求解（与 CSS cubic-bezier 同参数顺序） */
function cubicBezierEasing(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
  const slopeX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (x: number): number => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const dx = sampleX(t) - x;
      if (Math.abs(dx) < 1e-5) break;
      const d = slopeX(t);
      if (Math.abs(d) < 1e-6) break;
      t -= dx / d;
    }
    return sampleY(t);
  };
}

export const Easing = {
  linear: (t: number) => t,
  step0: () => 0,
  step1: () => 1,
  inQuad: (t: number) => t * t,
  outQuad: (t: number) => 1 - (1 - t) * (1 - t),
  inOutQuad: (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  inCubic: (t: number) => t * t * t,
  outCubic: (t: number) => 1 - Math.pow(1 - t, 3),
  inOutCubic: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outExpo: (t: number) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  inOutExpo: (t: number) =>
    t === 0 ? 0 : t === 1 ? 1 : t < 0.5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, -20 * t + 10)) / 2,
  outBack: (t: number) => {
    const c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  },
  inBack: (t: number) => {
    const c1 = 1.70158, c3 = c1 + 1;
    return c3 * t * t * t - c1 * t * t;
  },
  inOutBack: (t: number) => {
    const c1 = 1.70158, c2 = c1 * 1.525;
    return t < 0.5
      ? (Math.pow(2 * t, 2) * ((c2 + 1) * 2 * t - c2)) / 2
      : (Math.pow(2 * t - 2, 2) * ((c2 + 1) * (t * 2 - 2) + c2) + 2) / 2;
  },
  outCirc: (t: number) => Math.sqrt(1 - Math.pow(t - 1, 2)),
  inOutQuart: (t: number) => (t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2),
  outBounce: (t: number) => {
    const n1 = 7.5625, d1 = 2.75;
    if (t < 1 / d1) return n1 * t * t;
    if (t < 2 / d1) return n1 * (t -= 1.5 / d1) * t + 0.75;
    if (t < 2.5 / d1) return n1 * (t -= 2.25 / d1) * t + 0.9375;
    return n1 * (t -= 2.625 / d1) * t + 0.984375;
  },
  outElastic: (t: number) => {
    const c4 = (2 * Math.PI) / 3;
    return t === 0 ? 0 : t === 1 ? 1 : Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * c4) + 1;
  },
  /* 与 React Native / Remotion 同族：贝塞尔 + 组合器 */
  bezier: cubicBezierEasing,
  in: (e: (t: number) => number) => e,
  out: (e: (t: number) => number) => (t: number) => 1 - e(1 - t),
  inOut: (e: (t: number) => number) => (t: number) =>
    t < 0.5 ? e(2 * t) / 2 : 1 - e(2 - 2 * t) / 2
};
export type EasingFn = (t: number) => number;

type Extrapolate = 'extend' | 'clamp' | 'identity';

export interface InterpolateOptions {
  easing?: EasingFn;
  extrapolateLeft?: Extrapolate;
  extrapolateRight?: Extrapolate;
  /** 阶梯化：每 n 帧才更新一次数值（定格/卡帧风格） */
  posterize?: number;
}

export function interpolate(
  x: number,
  inputRange: [number, number],
  outputRange: [number, number],
  opts?: InterpolateOptions
): number {
  const [i0, i1] = inputRange, [o0, o1] = outputRange;
  const e = opts?.easing ?? Easing.linear;
  if (i1 === i0) return o0;
  const pz = opts?.posterize ?? 0;
  const xx = pz && pz > 0 ? i0 + Math.floor((x - i0) / pz) * pz : x;
  let t = (xx - i0) / (i1 - i0);
  const el = opts?.extrapolateLeft ?? 'extend', er = opts?.extrapolateRight ?? 'clamp';
  if (t <= 0) {
    if (el === 'clamp') t = 0;
    else if (el === 'identity') return x;
  } else if (t >= 1) {
    if (er === 'clamp') t = 1;
    else if (er === 'identity') return x;
  }
  const r = e(Math.min(1, Math.max(0, t)));
  return o0 + (o1 - o0) * r;
}

type SpringCfg = { damping?: number; stiffness?: number; mass?: number; overshootClamping?: boolean };

export interface SpringOptions {
  frame: number;
  fps?: number;
  from?: number;
  to?: number;
  config?: SpringCfg;
  durationInFrames?: number;
  /** 收敛判定阈值：spring 走完 durationInFrames 时距终值的剩余比例，默认 0.001 */
  durationRestThreshold?: number;
  /** 延迟多少帧开始（这些帧返回 from） */
  delay?: number;
  /** 反向播放 */
  reverse?: boolean;
}

function springValueAt(zeta: number, omega0: number, t: number): number {
  if (zeta < 1) {
    const omegaD = omega0 * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * omega0 * t) * (Math.cos(omegaD * t) + (zeta * omega0 / omegaD) * Math.sin(omegaD * t));
  }
  return 1 - (1 + omega0 * t) * Math.exp(-omega0 * t);
}

/* 执行顺序与 Remotion 一致：先拉伸到 durationInFrames，再 reverse，最后 delay 位移。 */
export function spring(opts: SpringOptions): number {
  const fps = opts.fps ?? 30;
  const from = opts.from ?? 0, to = opts.to ?? 1;
  const { damping = 10, stiffness = 100, mass = 1, overshootClamping = false } = opts.config ?? {};
  const delay = opts.delay ?? 0;
  const rest = opts.durationRestThreshold ?? 0.001;
  const dur = opts.durationInFrames && opts.durationInFrames > 0 ? opts.durationInFrames : null;

  const f = opts.frame - delay;
  if (f <= 0) return from;

  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  const omega0 = Math.sqrt(stiffness / mass);
  let t = f / fps;

  // 1) 拉伸到指定帧数
  if (dur) {
    const scale = solveScale(zeta, omega0, dur / fps, 1 - rest);
    if (scale > 0) t *= scale;
  }
  // 2) 反向
  if (opts.reverse) {
    const total = dur ? dur / fps : 1;
    t = Math.max(0, total - t);
  }

  const v = springValueAt(zeta, omega0, t);
  let out = from + (to - from) * v;
  if (overshootClamping) {
    const lo = Math.min(from, to), hi = Math.max(from, to);
    out = Math.min(hi, Math.max(lo, out));
  }
  return out;
}

function solveScale(zeta: number, omega0: number, tTarget: number, threshold: number): number {
  // 求 s 使 1 - envelope(s*tTarget) ≈ threshold；envelope = e^{-ζωt}(带振荡包络)
  const env = (tt: number) => Math.exp(-zeta * omega0 * tt) * (1 + zeta * omega0 * tt);
  let lo = 0.01, hi = 100;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (env(mid * tTarget) > 1 - threshold) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/* ---------- 确定性随机 / 噪声 ----------
 * 与 Remotion 的 random(seed) 同语义：同一 seed 永远同一结果，
 * 保证逐帧导出可复现（禁止 Math.random）。 */

export function random(seed: string | number): number {
  let h = 2166136261;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  let t = (h + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/* 一维平滑噪声（确定性，值域 0~1）：用于漂浮、抖动、有机运动 */
export function noise1D(x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const a = random('noise#' + i);
  const b = random('noise#' + (i + 1));
  const u = f * f * (3 - 2 * f);
  return a + (b - a) * u;
}

/* ---------- React 绑定 ---------- */

const R: any = (window as any).KV.React;
const RD: any = (window as any).KV.ReactDOM;
const { createContext, useContext, createElement, useState, useRef, useLayoutEffect, useEffect } = R;

type CtxVal = { frame: number; comp: Comp; offset: number };
// R 是运行期注入的 React（any），此处不经泛型
const Ctx: any = R.createContext({ frame: 0, offset: 0, comp: null });

export function useFrame(): number {
  return useContext(Ctx).frame;
}

export function useVideoConfig(): { width: number; height: number; fps: number; durationInFrames: number } {
  const { comp } = useContext(Ctx);
  return { width: comp.width, height: comp.height, fps: comp.fps, durationInFrames: comp.durationInFrames };
}

export function AbsoluteFill(props: any): any {
  return createElement('div', {
    style: {
      position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
      width: '100%', height: '100%', overflow: 'hidden', ...props.style
    },
    className: props.className,
    children: props.children
  });
}

export function Sequence(props: { from?: number; durationInFrames?: number; children?: any; style?: any; name?: string }): any {
  const ctx = useContext(Ctx);
  const from = Math.round(props.from ?? 0);
  const dur = props.durationInFrames;
  const local = ctx.frame - from;
  if (local < 0) return null;
  if (dur !== undefined && local >= dur) return null;
  return createElement(Ctx.Provider, { value: { ...ctx, frame: local, offset: ctx.offset + from } },
    createElement('div', { style: { position: 'absolute', inset: 0, ...props.style } }, props.children));
}

/* Remotion 命名对齐：useCurrentFrame 等价于 useFrame，便于直接搬运 Remotion 代码 */
export const useCurrentFrame = useFrame;

/* Series：子片段按 durationInFrames 顺序首尾相接，只渲染当前命中片段 */
export function Series(props: { children?: any }): any {
  const ctx = useContext(Ctx);
  const kids = R.Children.toArray(props.children);
  let acc = 0;
  for (const k of kids) {
    const dur = Math.round((k as any)?.props?.durationInFrames ?? 0);
    if (ctx.frame >= acc && ctx.frame < acc + dur) {
      return createElement(
        Ctx.Provider,
        { value: { ...ctx, frame: ctx.frame - acc, offset: ctx.offset + acc } },
        createElement('div', { style: { position: 'absolute', inset: 0 } }, k)
      );
    }
    acc += dur;
  }
  return null;
}

/* Freeze：把时间钉在指定帧，之后画面静止 */
export function Freeze(props: { frame?: number; children?: any }): any {
  const ctx = useContext(Ctx);
  const f = Math.round(props.frame ?? 0);
  const frozen = Math.min(f, ctx.frame);
  return createElement(
    Ctx.Provider,
    { value: { ...ctx, frame: frozen } },
    createElement('div', { style: { position: 'absolute', inset: 0 } }, props.children)
  );
}

/* ================= 音频 =================
 *
 * 与 Remotion 的 Audio 对齐：<Audio src volume startFrom durationInFrames playbackRate />
 *
 * 预览：真实发声。<audio> 元素不进 React 树（new Audio() 挂全局），由 __seek 统一对齐
 *       —— 播放时让它自己走（只在大幅漂移时纠偏），暂停/拖动时精确 seek 到帧对应时刻。
 * 导出：iframe 在 file:// 下不能用 blob:，所以音频由父窗口 OfflineAudioContext 离线混音，
 *       见 src/core/audio.ts；这里只负责把 slots 的静态描述交出去。
 *
 * 音量是每帧求值的：写 volume={interpolate(frame,[0,30],[0,1])} 就是真实的淡入。 */

const MEDIA: Record<string, string> = ((window as any).__MEDIA ?? {});

/** 工程素材 → 可播放 URL（父窗口注册的 blob: 表）。
 * 容错顺序：精确 → 忽略大小写 → 只比文件名（用户常把 assets/bgm.mp3 写成 bgm.mp3）。 */
export function staticFile(p: string): string {
  const raw = String(p ?? '');
  const norm = raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\//, '');
  if (MEDIA[norm]) return MEDIA[norm];
  const lower = norm.toLowerCase();
  for (const k of Object.keys(MEDIA)) {
    if (k.toLowerCase() === lower) return MEDIA[k];
  }
  const base = lower.split('/').pop() ?? lower;
  for (const k of Object.keys(MEDIA)) {
    if ((k.toLowerCase().split('/').pop() ?? '') === base) return MEDIA[k];
  }
  return raw;
}

type AudioSlot = {
  key: string;
  el: HTMLAudioElement;
  src: string;
  startFrame: number;
  endFrame: number;
  startFrom: number;
  rate: number;
};

const audioSlots = new Map<string, AudioSlot>();
let audioSeq = 0;
let playingFlag = false;
/** 主音量（预览总音量，不改用户代码里写的 volume） */
let masterVolume = 1;

export function setMasterVolume(v: number): void {
  masterVolume = Math.max(0, Math.min(1, Number(v) || 0));
  for (const s of audioSlots.values()) {
    const own = Number((s.el as any).__own ?? 1);
    try { s.el.volume = Math.max(0, Math.min(1, own * masterVolume)); } catch { /* 元素已销毁 */ }
  }
}

/** 与当前帧对齐所有音频。force=用户主动跳转，必须硬 seek；否则播放中只纠大漂移。 */
function syncAudio(frame: number, force: boolean): void {
  const comp = comps.find((c) => c.id === currentId) ?? comps[0];
  if (!comp) return;
  const fps = comp.fps;
  for (const s of audioSlots.values()) {
    const el = s.el;
    const inside = frame >= s.startFrame && frame < s.endFrame;
    if (!inside) {
      if (!el.paused) el.pause();
      continue;
    }
    const want = s.startFrom + ((frame - s.startFrame) / fps) * s.rate;
    const drift = Math.abs(el.currentTime - want);
    if (force || !playingFlag || drift > 0.35) {
      try { el.currentTime = want; } catch { /* 元数据未就绪，下一帧再试 */ }
    }
    if (playingFlag) {
      if (el.paused) void el.play().catch(() => { /* 未就绪或自动播放策略拦截 */ });
    } else if (!el.paused) {
      el.pause();
    }
  }
}

/** 播放状态由 Workspace 通过 __setPlaying 透传，音频据此决定自己走还是跟随 seek */
export function setPlaying(p: boolean): void {
  playingFlag = !!p;
  if (!playingFlag) {
    for (const s of audioSlots.values()) if (!s.el.paused) s.el.pause();
  }
}

/* ---------- 场景音轨：Copper 的 music/sound，以及工程配乐兜底 ----------
 *
 * 同一条通道：注册成普通 audioSlot，于是「播放跟着走、拖时间轴对齐、导出混音采样」
 * 全部复用上面那套逻辑，不需要第二套时钟。
 *
 * 优先级：代码里写的 <Audio> / 场景 audio → 工程配乐兜底（window.__AUTO_MUSIC）。
 * 兜底只在一处生效：assets 里有 bgm/music 命名的文件时，父窗口会注入它。 */
const sceneById = new Map<string, SceneDoc>();
const sceneAudioDone = new Set<string>();

function mountSceneAudio(comp: any): void {
  if (!comp?.id) return;
  if (sceneAudioDone.has(comp.id)) return;
  sceneAudioDone.add(comp.id);

  const explicit = sceneById.get(comp.id)?.audio ?? [];
  let list: SceneAudioItem[] = explicit.filter((a) => !!a.src);
  if (!list.length) {
    /* 手写 <Audio> 已经在播了就不叠加兜底，否则会两条音乐一起响 */
    if (audioSlots.size > 0) return;
    const auto = (window as any).__AUTO_MUSIC as { src?: string; volume?: number } | null;
    if (!auto?.src) return;
    list = [{ src: auto.src, volume: auto.volume ?? 0.85, at: 0 }];
  }

  const fps = sceneNum(comp.fps, 30);
  const total = sceneNum(comp.durationInFrames, 0);
  for (const a of list) {
    try {
      const AudioCtor: any = (window as any).Audio;
      const el: HTMLAudioElement = new AudioCtor();
      const url = staticFile(a.src!);
      el.src = url;
      el.preload = 'auto';
      el.loop = !!a.loop;
      const own = Math.max(0, Math.min(1, sceneNum(a.volume, 1)));
      (el as any).__own = own;
      el.volume = own * masterVolume;
      el.addEventListener('error', () => {
        try { (window as any).parent?.postMessage({ __tempus: 'audio-error', src: a.src, url }, '*'); } catch { /* 跨源忽略 */ }
      });
      const key = 'scene-au-' + (++audioSeq);
      const startFrame = Math.round(sceneNum(a.at, 0) * fps);
      const slot: AudioSlot = {
        key, el, src: url,
        startFrame,
        endFrame: total > 0 ? total : Number.MAX_SAFE_INTEGER,
        startFrom: sceneNum(a.from, 0),
        rate: sceneNum(a.rate, 1)
      };
      if (sceneNum(a.dur, 0) > 0) slot.endFrame = Math.min(slot.endFrame, startFrame + Math.round(sceneNum(a.dur, 0) * fps));
      audioSlots.set(key, slot);
      /* 音效（cut）：没写时长时按音频自己的长度收尾；配乐默认铺到片尾 */
      if (a.cut) {
        el.addEventListener('loadedmetadata', () => {
          if (!Number.isFinite(el.duration) || el.duration <= 0) return;
          const s = audioSlots.get(key);
          if (!s) return;
          s.endFrame = startFrame + Math.round((el.duration / Math.max(0.01, s.rate)) * fps);
        });
      }
    } catch { /* 单个音轨失败不影响画面 */ }
  }
}

export function Audio(props: {
  src: string;
  volume?: number;
  startFrom?: number;
  durationInFrames?: number;
  playbackRate?: number;
  muted?: boolean;
  loop?: boolean;
}): any {
  const ctx = useContext(Ctx);
  const comp = ctx.comp;
  const from = ctx.offset ?? 0;
  const url = staticFile(props.src ?? '');
  const dur = props.durationInFrames ?? Math.max(0, (comp?.durationInFrames ?? 0) - from);
  const rate = props.playbackRate ?? 1;

  const idRef: any = useRef('');
  if (!idRef.current) idRef.current = 'au-' + (++audioSeq);

  useLayoutEffect(() => {
    const AudioCtor: any = (window as any).Audio;
    const el = new AudioCtor() as HTMLAudioElement;
    el.src = url;
    el.preload = 'auto';
    el.loop = !!props.loop;
    el.volume = 0;
    /* 加载失败要说出来：否则就是「明明写了 Audio 却一点声音都没有」的静默故障 */
    el.addEventListener('error', () => {
      try {
        (window as any).parent?.postMessage({ __tempus: 'audio-error', src: props.src, url }, '*');
      } catch { /* 跨源不可写时忽略 */ }
    });
    const key = idRef.current;
    audioSlots.set(key, {
      key, el, src: url,
      startFrame: from, endFrame: from + dur,
      startFrom: props.startFrom ?? 0, rate
    });
    syncAudio(ctx.frame, true);
    return () => {
      const s = audioSlots.get(key);
      if (s) {
        try { s.el.pause(); } catch { /* 已销毁 */ }
        s.el.removeAttribute('src');
        audioSlots.delete(key);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  /* 每帧刷新：时间线区间 + 音量包络 + 倍速 */
  const slot = audioSlots.get(idRef.current);
  if (slot) {
    slot.startFrame = from;
    slot.endFrame = from + dur;
    slot.startFrom = props.startFrom ?? 0;
    slot.rate = rate;
    const v = props.muted ? 0 : Math.max(0, Math.min(1, props.volume ?? 1));
    (slot.el as any).__own = v;
    const eff = v * masterVolume;
    if (Math.abs(slot.el.volume - eff) > 0.004) slot.el.volume = eff;
    if (slot.el.playbackRate !== rate) slot.el.playbackRate = rate;
  }
  return null;
}

/** 交给父窗口做离线混音的描述（不含逐帧音量，音量由父窗口采样） */
export function collectAudio(): {
  startFrame: number; endFrame: number; startFrom: number; rate: number; volume: number; src: string;
}[] {
  const out: ReturnType<typeof collectAudio> = [];
  for (const s of audioSlots.values()) {
    if (!s.src) continue;
    out.push({
      startFrame: s.startFrame, endFrame: s.endFrame,
      startFrom: s.startFrom, rate: s.rate,
      volume: s.el.volume, src: s.src
    });
  }
  return out;
}

/** 只读当前各音频的瞬时音量，供父窗口采样音量包络 */
export function audioVolumes(): number[] {
  return Array.from(audioSlots.values()).map((s) => s.el.volume);
}

/* ---------- 场景 JSON 前端：Copper 等"编译期算完"的语言在这里落地 ----------
 * 契约刻意扁平：没有组件、没有闭包、没有跨帧状态，只有
 * 「某几帧里，把某个东西放在某个位置，带一个入场位移」。
 * 好处是它能被 Copper 在编译期完整算出来，也能被时间轴和导出当成纯数据看。 */

export type SceneShape =
  | 'cube' | 'ball' | 'plane' | 'cylinder' | 'cone' | 'torus' | 'ring' | 'tetra' | 'octa' | 'dodeca';

export interface SceneObject {
  shape?: SceneShape;
  size?: number;
  color?: string;
  x?: number; y?: number; z?: number;
  spin?: number; spinX?: number; spinY?: number;
  rough?: number; metal?: number;
  emissive?: string; emissivePower?: number;
  wire?: boolean; alpha?: number;
  scaleX?: number; scaleY?: number; scaleZ?: number;
}

export interface SceneLayer {
  type: 'text' | 'rect' | 'image' | 'ring' | 'bar' | 'poly' | 'grad' | 'three'
      | 'path' | 'ellipse' | 'arc' | 'video' | 'group'
      | 'noise' | 'gridbg' | 'vignette' | 'dots';
  x?: number; y?: number; w?: number; h?: number;
  text?: string; size?: number; color?: string; weight?: number;
  align?: 'left' | 'center' | 'right'; spacing?: number; lineHeight?: number;
  src?: string; radius?: number; opacity?: number;
  from?: number; dur?: number;
  enter?: { delay?: number; dur?: number; dx?: number; dy?: number; scale?: number; fade?: boolean };
  exit?: { dur?: number; dx?: number; dy?: number; scale?: number; wipe?: number; fade?: boolean };
  ease?: string;
  /* 2D 扩展 */
  thickness?: number; progress?: number; points?: string; color2?: string;
  /** 路径指令（viewBox 以中心为原点） */
  d?: string;
  /** 描边宽度，>0 时画描边 */
  stroke?: number;
  /** 是否填充，默认 true */
  fill?: boolean;
  /** 虚线，svg 写法 "12 8" */
  dash?: string;
  /** 混合模式 mix-blend-mode */
  blend?: string;
  /** 裁剪：直接写 CSS clip-path，例如 "circle(45% at 50% 50%)" */
  mask?: string;
  /** 真阴影（带偏移） */
  shadow?: { x?: number; y?: number; px?: number; color?: string };
  /** 渐变角度，默认 90 */
  gradAngle?: number;
  /** 打字机：每秒出几个字 */
  typing?: number;
  /** 图片/视频填充方式 */
  fit?: 'cover' | 'contain' | 'fill';
  loop?: boolean; rate?: number; muted?: boolean;
  /** 组：子层坐标相对组中心 */
  children?: SceneLayer[];
  /* 文字排版扩展 */
  /** 文字描边宽度 */
  textStroke?: number; textStrokeColor?: string;
  /** 文字渐变填充，[起色, 止色] */
  gradient?: [string, string]; gradientAngle?: number;
  /** 文字高亮条：0~1 是文字高度占比 */
  highlight?: number;
  /** 通用 CSS 滤镜追加，例如 "grayscale(1) contrast(1.2)" */
  cssFilter?: string;
  /** 沿路径运动：SVG 路径指令，anim 的 dist(0~100) 决定走到哪 */
  along?: string;
  /** 噪点强度 / 网格步长 / 暗角强度 / 点阵步长 */
  amount?: number; step?: number;
  /** 沿路径走了百分之几 */
  dist?: number;
  /** 数字滚动：文本里的 {} 换成这个值，anim 的 count 驱动 */
  count?: { from?: number; to?: number; decimals?: number };
  /** 等宽字体（代码块用） */
  mono?: boolean;
  /** 逐字亮起：chars 为已亮字数（可被 anim 驱动），hot 为亮色 */
  chars?: number;
  hot?: string;
  /* 3D 扩展 */
  objects?: SceneObject[];
  camera?: number; orbit?: number; pitch?: number; lookY?: number; fov?: number;
  lights?: { kind?: 'ambient' | 'dir' | 'point'; color?: string; power?: number; x?: number; y?: number; z?: number }[];
  particles?: { count?: number; spread?: number; size?: number; color?: string; spin?: number };
  /* 光效 */
  glow?: { px?: number; color?: string };
  edge?: { px?: number; color?: string };
  /* 补间：每个属性一段「从 a 到 b，用多少帧」，全程由帧号求值。
   * 同一属性写多段就是关键帧序列；loop 为 true 时按 span 循环。 */
  anim?: {
    prop?: 'dx' | 'dy' | 'scale' | 'rotate' | 'opacity' | 'blur' | 'dist'
      | 'w' | 'h' | 'size' | 'spacing' | 'radius' | 'progress' | 'stroke' | 'chars';
    from?: number; to?: number; t0?: number; dur?: number; ease?: string; loop?: boolean;
  }[];
}

/** 场景自带的一条音轨。与画面层一样是纯数据，Copper 在编译期就能写出来。 */
export interface SceneAudioItem {
  src?: string;
  /** 相对音量，0~1 */
  volume?: number;
  /** 从第几秒开始（场景内时间） */
  at?: number;
  /** 从音频的第几秒开始取 */
  from?: number;
  /** 播多少秒；不写 = 到片尾 */
  dur?: number;
  rate?: number;
  loop?: boolean;
  /** 音效：按音频自身长度收尾（配乐不写，铺到片尾） */
  cut?: boolean;
}

export interface SceneDoc {
  id?: string;
  width?: number; height?: number; fps?: number; durationInFrames?: number;
  bg?: string;
  marks?: { t: number; label: string }[];
  layers?: SceneLayer[];
  audio?: SceneAudioItem[];
}

const SCENE_FONT = '"Microsoft YaHei", "PingFang SC", system-ui, sans-serif';
const MONO_FONT = '"JetBrains Mono", "Cascadia Code", Consolas, "SFMono-Regular", Menlo, monospace';

/* 胶片颗粒：一张内联 SVG 噪声，铺满整屏当叠加层 */
const NOISE_URI = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180">'
  + '<filter id="n"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="3" stitchTiles="stitch"/></filter>'
  + '<rect width="180" height="180" filter="url(#n)"/></svg>'
)}`;

function sceneNum(v: unknown, d: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}

/* 一层一帧的样式：不可见返回 null（不生成 DOM，长片也不卡） */
function sceneLayerStyle(layer: SceneLayer, frame: number, compDur: number, offX = 0, offY = 0, z = 0): any | null {
  const from = sceneNum(layer.from, 0);
  let dur = sceneNum(layer.dur, compDur - from);
  /* dur 写 0 / 负数也当「一直到片尾」：库里默认不写时长，写 0 是最自然的表达 */
  if (dur <= 0) dur = Math.max(1, compDur - from);
  if (frame < from || frame >= from + dur) return null;

  const enter = layer.enter ?? {};
  const easeFn = (Easing as unknown as Record<string, EasingFn>)[layer.ease ?? 'outCubic'] ?? Easing.outCubic;
  const delay = sceneNum(enter.delay, 0);
  const enterDur = Math.max(1, sceneNum(enter.dur, 16));
  const p = easeFn(Math.max(0, Math.min(1, (frame - from - delay) / enterDur)));

  let opacity = sceneNum(layer.opacity, 1);
  if (layer.enter && enter.fade !== false) opacity *= p;
  /* 退场：不只淡出，还能推走 / 缩走 / 擦走（页间转场用这一套） */
  let eDx = 0, eDy = 0, eScale = 1, eWipe = 0;
  if (layer.exit) {
    const exitDur = Math.max(1, sceneNum(layer.exit.dur, 12));
    const q = Math.max(0, Math.min(1, (from + dur - frame) / exitDur));
    if (layer.exit.fade !== false) opacity *= q;
    const gone = 1 - q;
    eDx = gone * sceneNum(layer.exit.dx, 0);
    eDy = gone * sceneNum(layer.exit.dy, 0);
    eScale = 1 - gone * (1 - sceneNum(layer.exit.scale, 1));
    eWipe = gone * sceneNum(layer.exit.wipe, 0);
  }

  const dx = (1 - p) * sceneNum(enter.dx, 0);
  const dy = (1 - p) * sceneNum(enter.dy, 0);
  const sc = 1 - (1 - p) * (1 - sceneNum(enter.scale, 1));

  /* 补间：drift / grow / turn / dim / blur。
   * 都写成「从 a 到 b、用多少帧」，所以拖到任何一帧都和导出逐帧完全一致。 */
  let aDx = 0, aDy = 0, aScale = 1, aRot = 0, aMul = 1, aBlur = 0;
  /* 宽高、字号、圆角、进度、描边、字距、字数这些也走同一套求值 */
  const av: Record<string, number> = {};
  const propEase = (name?: string) =>
    (Easing as unknown as Record<string, EasingFn>)[name ?? layer.ease ?? 'outCubic'] ?? Easing.outCubic;
  for (const a of layer.anim ?? []) {
    const t0 = sceneNum(a.t0, 0);
    const span = Math.max(1, sceneNum(a.dur, 16));
    if (frame < t0) continue;
    let local = frame - t0;
    if (a.loop && local >= span) local = local % span;
    const ap = propEase(a.ease)(Math.max(0, Math.min(1, local / span)));
    const from = sceneNum(a.from, 0);
    const v = from + (sceneNum(a.to, 0) - from) * ap;
    const prop = a.prop ?? 'dx';
    if (prop === 'dx') aDx = v;
    else if (prop === 'dy') aDy = v;
    else if (prop === 'scale') aScale = v;
    else if (prop === 'rotate') aRot = v;
    else if (prop === 'opacity') aMul = v;
    else if (prop === 'blur') aBlur = v;
    else av[prop] = v;
  }
  const pick = (key: string, dflt: number): number => (av[key] ?? dflt);

  const base: any = {
    position: 'absolute',
    left: sceneNum(layer.x, 0) + offX,
    top: sceneNum(layer.y, 0) + offY,
    opacity: opacity * aMul,
    transform: `translate(-50%, -50%) translate(${dx + aDx + eDx}px, ${dy + aDy + eDy}px) scale(${sc * aScale * eScale}) rotate(${aRot}deg)`,
    willChange: 'opacity, transform',
    zIndex: z
  };
  if (layer.blend) base.mixBlendMode = layer.blend;
  if (layer.mask) base.clipPath = layer.mask;
  else if (eWipe > 0) base.clipPath = `inset(0 ${Math.min(100, eWipe)}% 0 0)`;
  /* 沿路径运动：offset-path 走一遍，dist 0~100 由 anim 驱动 */
  if (layer.along) {
    base.offsetPath = `path("${layer.along}")`;
    base.offsetDistance = `${pick('dist', sceneNum(layer.dist, 0))}%`;
    base.offsetRotate = '0deg';
    base.offsetAnchor = 'center';
  }

  /* 发光与描边：和 blur 共用一个 filter，别互相覆盖 */
  const filters: string[] = [];
  if (aBlur > 0) filters.push(`blur(${aBlur}px)`);
  if (layer.glow) {
    const g = `${sceneNum(layer.glow.px, 24)}px`;
    filters.push(`drop-shadow(0 0 ${g} ${layer.glow.color ?? '#4f7cff'})`);
  }
  if (layer.shadow) {
    const sx = sceneNum(layer.shadow.x, 0);
    const sy = sceneNum(layer.shadow.y, 12);
    const sp = sceneNum(layer.shadow.px, 24);
    filters.push(`drop-shadow(${sx}px ${sy}px ${sp}px ${layer.shadow.color ?? 'rgba(0,0,0,0.55)'})`);
  }
  if (layer.cssFilter) filters.push(layer.cssFilter);
  if (filters.length) base.filter = filters.join(' ');
  if (layer.edge) {
    base.border = `${sceneNum(layer.edge.px, 2)}px solid ${layer.edge.color ?? '#4f7cff'}`;
    base.boxSizing = 'border-box';
  }

  if (layer.type === 'text') {
    base.fontSize = pick('size', sceneNum(layer.size, 64));
    base.color = layer.color ?? '#e8ecf5';
    base.fontWeight = sceneNum(layer.weight, 600);
    base.fontFamily = layer.mono ? MONO_FONT : SCENE_FONT;
    base.textAlign = layer.align ?? 'center';
    base.letterSpacing = pick('spacing', sceneNum(layer.spacing, 0));
    base.lineHeight = sceneNum(layer.lineHeight, 1.25);
    base.whiteSpace = 'pre-wrap';
    /* 渐变文字：把背景裁到字里 */
    if (layer.gradient) {
      base.background = `linear-gradient(${sceneNum(layer.gradientAngle, 90)}deg, ${layer.gradient[0]}, ${layer.gradient[1]})`;
      base.backgroundClip = 'text';
      base.WebkitBackgroundClip = 'text';
      base.color = 'transparent';
    }
    /* 马克笔高亮：文字下半截铺一条色带 */
    if (!layer.gradient && layer.highlight) {
      const hh = Math.max(0, Math.min(1, sceneNum(layer.highlight, 0.36)));
      const band = layer.color2 ?? 'rgba(79,124,255,0.38)';
      base.backgroundImage = `linear-gradient(transparent ${(1 - hh) * 100}%, ${band} ${(1 - hh) * 100}%)`;
    }
    if (layer.textStroke) {
      base.WebkitTextStrokeWidth = `${sceneNum(layer.textStroke, 1)}px`;
      base.WebkitTextStrokeColor = layer.textStrokeColor ?? '#0b0e14';
    }
    const tw = pick('w', sceneNum(layer.w, 0));
    if (tw) { base.width = tw; base.whiteSpace = 'pre-wrap'; }
    return base;
  }

  if (layer.type === 'rect' || layer.type === 'ellipse') {
    base.width = pick('w', sceneNum(layer.w, 100));
    base.height = pick('h', sceneNum(layer.h, 100));
    base.background = layer.color ?? '#4f7cff';
    base.borderRadius = layer.type === 'ellipse' ? '50%' : pick('radius', sceneNum(layer.radius, 0));
    if (layer.stroke) {
      base.border = `${pick('stroke', layer.stroke)}px solid ${layer.color2 ?? layer.color ?? '#4f7cff'}`;
      base.boxSizing = 'border-box';
      if (layer.fill === false) base.background = 'transparent';
    }
    return base;
  }

  /* 圆环：conic-gradient 画进度，radial 遮罩挖空中间 */
  if (layer.type === 'ring') {
    const d = pick('w', sceneNum(layer.w, 120));
    const th = Math.max(1, pick('stroke', Math.max(1, sceneNum(layer.thickness, 8))));
    const p = Math.max(0, Math.min(1, pick('progress', sceneNum(layer.progress, 0.7))));
    base.width = d;
    base.height = d;
    base.borderRadius = '50%';
    base.background = `conic-gradient(${layer.color ?? '#4f7cff'} ${p * 360}deg, rgba(255,255,255,0.07) 0deg)`;
    const cut = `radial-gradient(farthest-side, transparent calc(100% - ${th}px), #000 calc(100% - ${th}px))`;
    (base as any).mask = cut;
    (base as any).webkitMask = cut;
    return base;
  }

  /* 进度条：外层是槽，内条在 sceneLayerNode 里补 */
  if (layer.type === 'bar') {
    base.width = pick('w', sceneNum(layer.w, 600));
    base.height = pick('h', sceneNum(layer.h, 10));
    base.background = 'rgba(255,255,255,0.08)';
    base.borderRadius = pick('radius', sceneNum(layer.radius, 5));
    base.overflow = 'hidden';
    return base;
  }

  /* 渐变块 */
  if (layer.type === 'grad') {
    base.width = pick('w', sceneNum(layer.w, 520));
    base.height = pick('h', sceneNum(layer.h, 180));
    const ang = sceneNum(layer.gradAngle, 90);
    base.background = `linear-gradient(${ang}deg, ${layer.color ?? '#4f7cff'}, ${layer.color2 ?? '#a855f7'})`;
    base.borderRadius = pick('radius', sceneNum(layer.radius, 20));
    return base;
  }

  /* 多边形 / 路径：交给 SVG，坐标按中心算 */
  if (layer.type === 'poly' || layer.type === 'path' || layer.type === 'arc') {
    base.width = pick('w', sceneNum(layer.w, 320));
    base.height = pick('h', sceneNum(layer.h, 320));
    if (layer.stroke) base.overflow = 'visible';
    return base;
  }

  /* 组：子层坐标相对组中心 */
  if (layer.type === 'group') {
    base.width = pick('w', sceneNum(layer.w, 0));
    base.height = pick('h', sceneNum(layer.h, 0));
    return base;
  }

  if (layer.type === 'image' || layer.type === 'video') {
    base.width = pick('w', sceneNum(layer.w, 320));
    base.height = pick('h', sceneNum(layer.h, 180));
    base.overflow = 'hidden';
    base.borderRadius = pick('radius', sceneNum(layer.radius, 0));
    return base;
  }

  /* 全屏叠加层：噪点、网格、暗角、点阵 —— 不参与布局 */
  if (layer.type === 'noise' || layer.type === 'gridbg' || layer.type === 'vignette' || layer.type === 'dots') {
    base.left = 0;
    base.top = 0;
    base.transform = 'none';
    base.width = '100%';
    base.height = '100%';
    base.opacity = opacity * aMul;
    return base;
  }

  /* 3D 舞台：canvas 自己铺满，不要 transform 干扰 */
  if (layer.type === 'three') {
    base.left = 0;
    base.top = 0;
    base.transform = 'none';
    base.opacity = opacity * aMul;
    base.width = '100%';
    base.height = '100%';
    return base;
  }

  base.width = sceneNum(layer.w, 200);
  base.height = sceneNum(layer.h, 200);
  base.borderRadius = sceneNum(layer.radius, 0);
  base.overflow = 'hidden';
  return base;
}

/** 3D 舞台：three.js 按帧求值，旋转角只由 frame 决定，所以拖时间轴和导出逐帧一致 */
function ThreeStage(props: { layer: SceneLayer; frame: number; width: number; height: number }): any {
  const ref: any = useRef(null);
  const box: any = useRef(null);
  const layer = props.layer;
  /* 物体/灯光/粒子换了就重建，同一个场景里只建一次 */
  const sig = JSON.stringify([layer.objects, layer.lights, layer.particles]);

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    try {
      if (!box.current || box.current.sig !== sig) {
        const w = props.width || 1920;
        const h = props.height || 1080;
        const renderer = new ThreeNS.WebGLRenderer({ canvas: cv, antialias: true, alpha: true, preserveDrawingBuffer: true });
        renderer.setPixelRatio(1);
        renderer.setClearColor(0x000000, 0);
        renderer.setSize(w, h, false);
        const scene = new ThreeNS.Scene();
        const cam = new ThreeNS.PerspectiveCamera(45, w / h, 1, 20000);

        const lights = layer.lights;
        if (lights && lights.length) {
          for (const L of lights) {
            const kind = L.kind ?? 'dir';
            const color = L.color ?? '#ffffff';
            const power = sceneNum(L.power, kind === 'ambient' ? 0.8 : 1.5);
            if (kind === 'ambient') {
              scene.add(new ThreeNS.AmbientLight(color, power));
            } else if (kind === 'point') {
              const p = new ThreeNS.PointLight(color, power, 0);
              p.position.set(sceneNum(L.x, 300), sceneNum(L.y, 320), sceneNum(L.z, 420));
              scene.add(p);
            } else {
              const d = new ThreeNS.DirectionalLight(color, power);
              d.position.set(sceneNum(L.x, 320), sceneNum(L.y, 460), sceneNum(L.z, 700));
              scene.add(d);
            }
          }
          /* 只写了点光源/方向光时补一盏弱环境光，否则背光面全黑 */
          if (!lights.some((L) => (L.kind ?? 'dir') === 'ambient')) {
            scene.add(new ThreeNS.AmbientLight(0xffffff, 0.5));
          }
        } else {
          scene.add(new ThreeNS.AmbientLight(0xffffff, 0.85));
          const d1 = new ThreeNS.DirectionalLight(0xffffff, 1.7); d1.position.set(320, 460, 700); scene.add(d1);
          const d2 = new ThreeNS.DirectionalLight(0x7aa2ff, 0.9); d2.position.set(-420, -260, -360); scene.add(d2);
        }

        const meshes = (layer.objects ?? []).map((o) => {
          const size = sceneNum(o.size, 200);
          let geo: any;
          switch (o.shape) {
            case 'ball': geo = new ThreeNS.SphereGeometry(size, 48, 32); break;
            case 'plane': geo = new ThreeNS.PlaneGeometry(size, size * sceneNum(o.scaleY, 0.62)); break;
            case 'cylinder': geo = new ThreeNS.CylinderGeometry(size / 2, size / 2, size, 44); break;
            case 'cone': geo = new ThreeNS.ConeGeometry(size / 2, size, 44); break;
            case 'torus': geo = new ThreeNS.TorusGeometry(size / 2, size / 7, 26, 60); break;
            case 'ring': geo = new ThreeNS.TorusGeometry(size / 2, size / 26, 18, 80); break;
            case 'tetra': geo = new ThreeNS.TetrahedronGeometry(size / 2); break;
            case 'octa': geo = new ThreeNS.OctahedronGeometry(size / 2); break;
            case 'dodeca': geo = new ThreeNS.DodecahedronGeometry(size / 2); break;
            default: geo = new ThreeNS.BoxGeometry(size, size, size);
          }
          const alpha = sceneNum(o.alpha, 1);
          const mat = new ThreeNS.MeshStandardMaterial({
            color: o.color ?? '#4f7cff',
            roughness: sceneNum(o.rough, 0.34),
            metalness: sceneNum(o.metal, 0.38),
            emissive: o.emissive ?? '#000000',
            emissiveIntensity: sceneNum(o.emissivePower, 1),
            wireframe: o.wire === true,
            transparent: alpha < 1,
            opacity: alpha
          });
          const m = new ThreeNS.Mesh(geo, mat);
          m.position.set(sceneNum(o.x, 0), sceneNum(o.y, 0), sceneNum(o.z, 0));
          m.scale.set(sceneNum(o.scaleX, 1), sceneNum(o.scaleY, 1), sceneNum(o.scaleZ, 1));
          scene.add(m);
          return {
            mesh: m, spin: sceneNum(o.spin, 0.5),
            spinX: sceneNum(o.spinX, 1), spinY: sceneNum(o.spinY, 1),
            x: sceneNum(o.x, 0), y: sceneNum(o.y, 0)
          };
        });

        /* 粒子：确定性随机分布，不依赖 Math.random，导出一致 */
        let points: any = null;
        const pc = layer.particles;
        if (pc) {
          const count = Math.max(1, Math.min(20000, Math.round(sceneNum(pc.count, 800))));
          const spread = sceneNum(pc.spread, 620);
          const arr = new Float32Array(count * 3);
          const hash = (n: number) => {
            const v = Math.sin(n * 127.1 + 311.7) * 43758.5453;
            return v - Math.floor(v);
          };
          for (let k = 0; k < count; k++) {
            const r = spread * Math.cbrt(hash(k * 3 + 1));
            const th = hash(k * 3 + 2) * Math.PI * 2;
            const ph = Math.acos(2 * hash(k * 3 + 3) - 1);
            arr[k * 3] = r * Math.sin(ph) * Math.cos(th);
            arr[k * 3 + 1] = r * Math.cos(ph);
            arr[k * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
          }
          const geo = new ThreeNS.BufferGeometry();
          geo.setAttribute('position', new ThreeNS.BufferAttribute(arr, 3));
          const mat = new ThreeNS.PointsMaterial({
            size: sceneNum(pc.size, 4), color: pc.color ?? '#8ab4ff',
            transparent: true, opacity: 0.85, sizeAttenuation: true
          });
          points = new ThreeNS.Points(geo, mat);
          scene.add(points);
        }

        box.current = { renderer, scene, cam, meshes, points, sig };
      }

      const { renderer, scene, cam, meshes, points } = box.current;
      const orbit = (sceneNum(layer.orbit, 0) * Math.PI) / 180;
      const pitch = (sceneNum(layer.pitch, 8) * Math.PI) / 180;
      const dist = sceneNum(layer.camera, 900);
      const fov = sceneNum(layer.fov, 45);
      if (cam.fov !== fov) { cam.fov = fov; cam.updateProjectionMatrix(); }
      cam.position.set(
        Math.sin(orbit) * dist * Math.cos(pitch),
        Math.sin(pitch) * dist,
        Math.cos(orbit) * dist * Math.cos(pitch)
      );
      cam.lookAt(0, sceneNum(layer.lookY, 0), 0);
      for (const m of meshes) {
        m.mesh.rotation.y = props.frame * 0.012 * m.spin * m.spinY;
        m.mesh.rotation.x = props.frame * 0.005 * m.spinX;
        /* 轻微上下浮动，仍是 frame 的纯函数 */
        m.mesh.position.y = m.y + Math.sin(props.frame * 0.03 + m.x * 0.01) * 12;
      }
      if (points) {
        const sp = sceneNum(layer.particles?.spin, 0.2);
        points.rotation.y = props.frame * 0.002 * sp;
      }
      renderer.render(scene, cam);
    } catch {
      /* WebGL 不可用（无头环境偶发）：留个底色，不让整帧挂掉 */
      cv.style.background = 'radial-gradient(circle at 50% 40%, #22304d, #0b0e14)';
    }
  });
  return createElement('canvas', {
    ref,
    style: { position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }
  });
}

/** 取某个属性在某一帧的值（补间序列；同属性多段就是关键帧） */
function animValue(layer: SceneLayer, key: string, frame: number, dflt: number): number {
  let v = dflt;
  const easeOf = (n?: string) => (Easing as any)[n ?? layer.ease ?? 'outCubic'] ?? Easing.outCubic;
  for (const a of layer.anim ?? []) {
    if ((a.prop ?? '') !== key) continue;
    const t0 = sceneNum(a.t0, 0);
    const span = Math.max(1, sceneNum(a.dur, 16));
    if (frame < t0) continue;
    let local = frame - t0;
    if (a.loop && local >= span) local = local % span;
    const p = easeOf(a.ease)(Math.max(0, Math.min(1, local / span)));
    const from = sceneNum(a.from, 0);
    v = from + (sceneNum(a.to, 0) - from) * p;
  }
  return v;
}

/** 视频层：currentTime 跟着帧走，导出逐帧也对得上 */
function VideoLayer(props: { layer: SceneLayer; frame: number; fps: number; style: any }): any {
  const ref: any = useRef(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const t = props.frame / (props.fps || 30);
    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
    const target = dur && props.layer.loop ? t % dur : t;
    try {
      if (Math.abs(v.currentTime - target) > 0.03) v.currentTime = target;
    } catch { /* 元数据未就绪，下一帧再试 */ }
  });
  return createElement('video', {
    ref,
    src: staticFile(props.layer.src ?? ''),
    muted: true,
    playsInline: true,
    style: { ...props.style, objectFit: props.layer.fit ?? 'cover', display: 'block' }
  });
}

function sceneLayerNode(
  layer: SceneLayer, frame: number, compDur: number, i: number,
  w: number, h: number, fps: number, offX = 0, offY = 0
): any {
  const style = sceneLayerStyle(layer, frame, compDur, offX, offY, i);
  if (!style) return null;

  if (layer.type === 'text') {
    let txt = layer.text ?? '';
    const cnt = (layer as any).count;
    if (cnt) {
      const from = sceneNum(cnt.from, 0);
      const v = animValue(layer, 'count', frame, from);
      const dec = Math.max(0, Math.min(6, sceneNum(cnt.decimals, 0)));
      let s = v.toFixed(dec);
      const neg = s.startsWith('-');
      if (neg) s = s.slice(1);
      const dot = s.indexOf('.');
      const head = dot < 0 ? s : s.slice(0, dot);
      const tail = dot < 0 ? '' : s.slice(dot);
      s = head.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + tail;
      if (neg) s = '-' + s;
      txt = txt.includes('{}') ? txt.replace('{}', s) : s;
    }
    const cps = sceneNum(layer.typing, 0);
    if (cps > 0) {
      const startFrame = sceneNum(layer.from, 0) + sceneNum(layer.enter?.delay, 0);
      const shown = Math.floor(Math.max(0, frame - startFrame) / (fps || 30) * cps);
      txt = txt.slice(0, Math.max(0, shown));
    }
    /* 逐字亮起：前 n 个字用 hot 色，剩下的还是本色，字幕/歌词卡拉 OK 全靠它 */
    const hot = (layer as any).hot as string | undefined;
    if (hot) {
      const n = Math.max(0, Math.min(txt.length, animValue(layer, 'chars', frame, sceneNum(layer.chars, 0))));
      const cut = Math.round(n);
      return createElement('div', { key: i, style },
        createElement('span', { key: 'a', style: { color: hot } }, txt.slice(0, cut)),
        createElement('span', { key: 'b' }, txt.slice(cut)));
    }
    return createElement('div', { key: i, style }, txt);
  }

  if (layer.type === 'rect' || layer.type === 'ellipse' || layer.type === 'group') {
    if (layer.type === 'group') {
      const gw = sceneNum(layer.w, 0);
      const gh = sceneNum(layer.h, 0);
      const kids = (layer.children ?? []).map((c, k) =>
        sceneLayerNode(c, frame, compDur, k, w, h, fps, gw / 2, gh / 2));
      return createElement('div', { key: i, style }, kids);
    }
    return createElement('div', { key: i, style });
  }

  if (layer.type === 'bar') {
    const p = Math.max(0, Math.min(1, animValue(layer, 'progress', frame, sceneNum(layer.progress, 0.6))));
    return createElement('div', { key: i, style },
      createElement('div', {
        style: {
          width: `${p * 100}%`, height: '100%',
          background: layer.color ?? '#4f7cff',
          borderRadius: sceneNum(layer.radius, 5)
        }
      })
    );
  }

  if (layer.type === 'poly' || layer.type === 'path' || layer.type === 'arc') {
    const bw = sceneNum(layer.w, 320);
    const bh = sceneNum(layer.h, 320);
    const stroke = sceneNum(layer.stroke, 0);
    const fillMode = layer.fill === false ? 'none' : (layer.color ?? '#a855f7');
    const paint: any = stroke > 0
      ? {
          fill: fillMode, stroke: layer.color2 ?? layer.color ?? '#a855f7',
          strokeWidth: stroke, strokeLinejoin: 'round', strokeLinecap: 'round',
          strokeDasharray: layer.dash ?? undefined
        }
      : { fill: fillMode, strokeDasharray: layer.dash ?? undefined, stroke: layer.color2 ?? undefined, strokeWidth: layer.dash ? 2 : 0 };
    const shape = layer.type === 'poly'
      ? createElement('polygon', { points: layer.points ?? '', ...paint })
      : createElement('path', { d: layer.d ?? '', ...paint });
    return createElement('svg', {
      key: i, width: bw, height: bh,
      viewBox: `${-bw / 2} ${-bh / 2} ${bw} ${bh}`,
      style
    }, shape);
  }

  if (layer.type === 'three') return createElement(ThreeStage, { key: i, layer, frame, width: w, height: h });

  if (layer.type === 'noise') {
    const a = Math.max(0, Math.min(1, sceneNum(layer.amount, 0.055)));
    return createElement('div', {
      key: i,
      style: {
        ...style,
        opacity: (style.opacity ?? 1) * a,
        backgroundImage: `url("${NOISE_URI}")`,
        backgroundSize: '180px 180px',
        mixBlendMode: layer.blend ?? 'overlay',
        pointerEvents: 'none'
      }
    });
  }

  if (layer.type === 'gridbg') {
    const st = Math.max(6, sceneNum(layer.step, 80));
    const c = layer.color ?? 'rgba(255,255,255,0.055)';
    return createElement('div', {
      key: i,
      style: {
        ...style,
        backgroundImage:
          `linear-gradient(${c} 1px, transparent 1px), linear-gradient(90deg, ${c} 1px, transparent 1px)`,
        backgroundSize: `${st}px ${st}px`,
        pointerEvents: 'none'
      }
    });
  }

  if (layer.type === 'vignette') {
    const a = Math.max(0, Math.min(1, sceneNum(layer.amount, 0.55)));
    return createElement('div', {
      key: i,
      style: {
        ...style,
        background: `radial-gradient(circle at 50% 50%, transparent 40%, rgba(0,0,0,${a}) 100%)`,
        pointerEvents: 'none'
      }
    });
  }

  if (layer.type === 'dots') {
    const st = Math.max(8, sceneNum(layer.step, 28));
    const d = Math.max(0.5, sceneNum(layer.amount, 1.4));
    const c = layer.color ?? 'rgba(255,255,255,0.10)';
    return createElement('div', {
      key: i,
      style: {
        ...style,
        backgroundImage: `radial-gradient(${c} ${d}px, transparent ${d}px)`,
        backgroundSize: `${st}px ${st}px`,
        pointerEvents: 'none'
      }
    });
  }

  if (layer.type === 'video') return createElement(VideoLayer, { key: i, layer, frame, fps, style });

  return createElement('img', {
    key: i,
    src: staticFile(layer.src ?? ''),
    alt: '',
    style: { ...style, objectFit: layer.fit ?? 'cover', display: 'block' }
  });
}

function SceneView(props: { scene: SceneDoc; frame: number }): any {
  const s = props.scene;
  const dur = sceneNum(s.durationInFrames, 150);
  const bg = s.bg ?? '#0e1116';
  const w = sceneNum(s.width, 1920);
  const h = sceneNum(s.height, 1080);
  const fps = sceneNum(s.fps, 30);
  const layers = (s.layers ?? []).map((l, i) => sceneLayerNode(l, props.frame, dur, i, w, h, fps));
  return createElement('div', {
    style: { position: 'absolute', inset: 0, background: bg, overflow: 'hidden', fontFamily: SCENE_FONT }
  }, layers);
}

/** 注册一份场景 JSON：合成 + 章节一次到位，预览/时间轴/导出都走同一条路 */
export function registerScene(scene: SceneDoc): void {
  const durationInFrames = sceneNum(scene.durationInFrames, 150);
  const id = scene.id ?? 'main';
  sceneById.set(id, scene);
  registerComposition({
    id,
    width: sceneNum(scene.width, 1920),
    height: sceneNum(scene.height, 1080),
    fps: sceneNum(scene.fps, 30),
    durationInFrames,
    component: (props: { frame: number }) => createElement(SceneView, { scene, frame: props.frame })
  });
  for (const m of scene.marks ?? []) mark(m.t, m.label);
}

/* ---------- 引导与确定性 seek ---------- */

export function init(opts: { compId?: string | null }): void {
  /* 不能在这里清空 marks：mark() 写在用户模块顶层，模块求值早于 init，
   * 一清就把时间轴上的章节全抹掉了（旧版时间轴因此永远只有一条空轨道）。 */
  const comp = (opts.compId ? comps.find((c) => c.id === opts.compId) : null) ?? comps[0];
  if (!comp) {
    document.body.innerHTML = '<div style="color:#94a3b8;font:14px system-ui;padding:24px">该工程尚未注册任何合成（registerComposition）。</div>';
    (window as any).__ready = true;
    return;
  }
  currentId = comp.id;
  let setFrame: ((n: number) => void) | null = null;
  let pendingFrame: number | null = null;

  const Root = (): any => {
    // 初渲染消费 seek 提前量：无头渲染在首帧提交前就会调 __seek(0)
    const [frame, sf] = useState(pendingFrame ?? 0);
    pendingFrame = null;
    setFrame = sf;
    return createElement(Ctx.Provider, { value: { frame, comp, offset: 0 } }, createElement(comp.component, { frame }));
  };

  const root = RD.createRoot(document.getElementById('root')!);
  root.render(createElement(Root));

  (window as any).__seek = (n: number): void => {
    // flushSync 保证求值返回时 DOM 已是第 n 帧（确定性截图的前提）；
    // setFrame 未就绪（首帧尚未提交）时先记入 pendingFrame，由 Root 初渲染消费。
    const target = Math.round(n);
    RD.flushSync(() => {
      if (setFrame) setFrame(target);
      else pendingFrame = target;
    });
    (window as any).__frame = target;
    (window as any).__seekSeq = ((window as any).__seekSeq ?? 0) + 1;
    /* 音轨在首帧渲染之后再挂：这样手写 <Audio> 已注册，兜底配乐不会抢着加第二条 */
    try { mountSceneAudio(comp); } catch { /* 音轨问题不影响画面 */ }
    /* 画面驱动音频：暂停/拖动时精确定位，播放中只纠大漂移 */
    try { syncAudio(target, !playingFlag); } catch { /* 音频未就绪不影响画面 */ }
  };
  (window as any).__setPlaying = (p: boolean): void => setPlaying(p);
  (window as any).__setMasterVolume = (v: number): void => setMasterVolume(v);
  (window as any).__collectAudio = (): any => collectAudio();
  (window as any).__audioVolumes = (): number[] => audioVolumes();
  /* 排障用：一眼看出「有没有挂上、是不是在播、卡在哪一帧」 */
  (window as any).__audioState = (): any[] => Array.from(audioSlots.values()).map((s) => ({
    src: s.src.split('/').pop(), paused: s.el.paused,
    t: +s.el.currentTime.toFixed(3), start: s.startFrame, end: s.endFrame,
    vol: +s.el.volume.toFixed(3), dur: Number.isFinite(s.el.duration) ? +s.el.duration.toFixed(2) : null
  }));
  (window as any).__media = MEDIA;
  (window as any).__comp = { id: comp.id, width: comp.width, height: comp.height, fps: comp.fps, durationInFrames: comp.durationInFrames };
  (window as any).__comps = listCompositions();
  (window as any).__ready = true;
}

export function currentCompId(): string | null {
  return currentId;
}

/* window.KR 汇总（用户代码通过 import {..} from 'tempus' 拿到同一批引用） */
const KR = {
  registerComposition, listCompositions, mark, getMarks,
  interpolate, spring, Easing, random, noise1D,
  useFrame, useCurrentFrame, useVideoConfig,
  Sequence, Series, Freeze, AbsoluteFill, init, currentCompId,
  Audio, staticFile, setPlaying, collectAudio, audioVolumes, setMasterVolume,
  registerScene
};
(window as any).KR = KR;
