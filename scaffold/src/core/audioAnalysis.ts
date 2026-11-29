import { decodeAudio } from './audio';

/* 音频节拍分析：给没有耳朵的 AI 一张“能看的声音地图”。
 *
 * 人导入音乐后拖一下就知道鼓点在哪；纯文本模型看不见波形，只能猜 BPM，
 * 所以这里把真实音频拆成频谱通量（spectral flux）→ 音头（onset）→ 拍网格，
 * 再按视频帧率换算成可以直接写进代码的帧号。
 *
 * 纪律：所有音乐卡点都应以本文件的返回值为准，不要用“大概 2 秒一下”去估。 */

export type AnalysisBeat = {
  /** 精确拍点时间（秒） */
  time: number;
  /** 离它最近的视频帧 */
  frame: number;
  /** 不晚于拍点的帧（画面在这里切，声音已经响了一点） */
  frameFloor: number;
  /** 不早于拍点的帧（画面在这里切，声音刚好或稍晚） */
  frameCeil: number;
  /** 最近帧相对拍点的毫秒偏差（正=画面晚于声音） */
  deltaMs: number;
  /** 0~1，拍点处真实能量 */
  strength: number;
  /** 小节内第几拍（1~4） */
  beatInBar: number;
};

export type AnalysisOnset = {
  time: number;
  frame: number;
  frameFloor: number;
  frameCeil: number;
  deltaMs: number;
  strength: number;
};

export type AudioAnalysis = {
  ok: true;
  path: string;
  durationSec: number;
  sampleRate: number;
  channels: number;
  fps: number;
  bpm: number;
  bpmSource: 'auto' | 'hint';
  confidence: number;
  beatsPerBar: number;
  beatCount: number;
  beats: AnalysisBeat[];
  /** 最近的视频帧号数组，等价 beats[i].frame，方便直接抄进代码 */
  beatFrames: number[];
  downbeats: AnalysisBeat[];
  onsets: AnalysisOnset[];
  /** 音头最近的视频帧号数组，等价 onsets[i].frame */
  onsetFrames: number[];
  waveform: number[];
  spectrum: {
    /** 每个点隔多少秒 */
    stepSec: number;
    /** 20~250Hz 低频（鼓、贝斯） */
    low: number[];
    /** 250~2000Hz 中频（人声、主旋律） */
    mid: number[];
    /** 2000~8000Hz 高频（镲、空气感） */
    high: number[];
  };
  warnings: string[];
};

const TARGET_RATE = 16000;
const FFT_SIZE = 1024;
const HOP = 256;

function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i], ti = im[i];
      re[i] = re[j]; im[i] = im[j];
      re[j] = tr; im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

function monoAt(buf: AudioBuffer, i: number): number {
  let v = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) v += buf.getChannelData(c)[i] ?? 0;
  return v / Math.max(1, buf.numberOfChannels);
}

function downsample(buf: AudioBuffer): { data: Float32Array; rate: number } {
  const src = buf.sampleRate;
  const factor = Math.max(1, Math.floor(src / TARGET_RATE));
  const len = Math.floor(buf.length / factor);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let sum = 0;
    const s = i * factor;
    for (let k = 0; k < factor; k++) sum += monoAt(buf, s + k);
    out[i] = sum / factor;
  }
  return { data: out, rate: src / factor };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = values.slice().sort((a, b) => a - b);
  return s[Math.max(0, Math.min(s.length - 1, Math.floor(s.length * p)))] ?? 0;
}

export async function analyzeAudio(
  absPath: string,
  opts: { fps?: number; bpmHint?: number } = {}
): Promise<AudioAnalysis> {
  const fps = Math.max(1, Math.min(120, Math.round(opts.fps ?? 30)));
  const buf = await decodeAudio(absPath);
  const { data, rate } = downsample(buf);
  const nSamples = data.length;
  if (nSamples < FFT_SIZE) throw new Error('音频太短，无法分析');

  const hann = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FFT_SIZE - 1));

  const frames = Math.max(0, Math.floor((nSamples - FFT_SIZE) / HOP) + 1);
  const flux = new Float32Array(frames);
  const lowRaw = new Float32Array(frames);
  const midRaw = new Float32Array(frames);
  const highRaw = new Float32Array(frames);
  const prev = new Float32Array(FFT_SIZE / 2);
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const binHz = rate / FFT_SIZE;

  for (let f = 0; f < frames; f++) {
    const off = f * HOP;
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] = data[off + i] * hann[i];
      im[i] = 0;
    }
    fft(re, im);
    let sumFlux = 0;
    let low = 0, mid = 0, high = 0;
    for (let k = 1; k < FFT_SIZE / 2; k++) {
      const mag = Math.hypot(re[k], im[k]);
      const db = Math.log1p(mag * 20);
      const d = db - prev[k];
      if (d > 0) sumFlux += d;
      prev[k] = db;
      const hz = k * binHz;
      if (hz <= 250) low += mag;
      else if (hz <= 2000) mid += mag;
      else if (hz <= 8000) high += mag;
    }
    flux[f] = sumFlux;
    lowRaw[f] = low;
    midRaw[f] = mid;
    highRaw[f] = high;
  }

  /* 平滑 + 归一化到 95 分位，避免不同音量歌的阈值差太多 */
  const env = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const a = flux[Math.max(0, i - 1)], b = flux[i], c = flux[Math.min(frames - 1, i + 1)];
    env[i] = (a + 2 * b + c) / 4;
  }
  const p95 = percentile(Array.from(env), 0.95) || 1;
  let sum = 0;
  for (let i = 0; i < frames; i++) { env[i] = env[i] / p95; sum += env[i]; }
  const mean = sum / Math.max(1, frames);
  let varSum = 0;
  for (let i = 0; i < frames; i++) { const d = env[i] - mean; varSum += d * d; }
  const std = Math.sqrt(varSum / Math.max(1, frames));

  const envRate = rate / HOP;
  const durationSec = buf.duration;

  /* ---------- 音头：先找频谱通量峰，再回到原始波形把时间精修到毫秒级 ----------
   * 频谱峰常比真实发声早 30~50ms（FFT 窗口把声音“提前”吃进来），
   * 直接拿它当卡点时间会整体抢拍，所以每个峰都要回波形找能量起跳点。 */
  const onsetThr = Math.max(0.15, mean + std * 1.1);
  const minGap = Math.max(1, Math.floor(envRate * 0.075));
  const peakFrames: number[] = [];
  let lastPeak = -minGap;
  for (let i = 1; i < frames - 1; i++) {
    if (env[i] < onsetThr) continue;
    if (!(env[i] >= env[i - 1] && env[i] >= env[i + 1])) continue;
    if (i - lastPeak < minGap) continue;
    peakFrames.push(i);
    lastPeak = i;
  }

  const rmsStep = Math.max(1, Math.round(rate * 0.002)); /* 2ms 一格 */
  const rmsWin = Math.max(rmsStep, Math.round(rate * 0.006));
  function refineOnset(frameIndex: number): { time: number; energy: number } {
    /* 频谱峰来自整窗累积，通常比真实发声早半个窗；先补回半窗，再只在 ±40ms
     * 内找一次能量起跳，避免窗口跨到前一个鼓点、把时间拖到两拍之间。 */
    const coarse = (frameIndex * HOP + FFT_SIZE / 2) / rate;
    const lo = Math.max(0, Math.round((coarse - 0.04) * rate));
    const hi = Math.min(nSamples, Math.round((coarse + 0.04) * rate));
    const len = Math.max(1, Math.floor((hi - lo) / rmsStep));
    const energy = new Float32Array(len);
    let peak = 0, peakAt = 0;
    for (let j = 0; j < len; j++) {
      const s = lo + j * rmsStep;
      const end = Math.min(hi, s + rmsWin);
      let e = 0;
      for (let q = s; q < end; q++) e += data[q] * data[q];
      energy[j] = e / Math.max(1, end - s);
      if (energy[j] > peak) { peak = energy[j]; peakAt = j; }
    }
    let j = peakAt;
    /* 往前走到能量真正开始抬升的那一格。用“持续下降”而不是死阈值：
     * 真实音乐常有底噪/铺底，绝对阈值会把起点一路拖到窗口开头。 */
    while (j > 0 && energy[j] > peak * 0.02 && energy[j - 1] <= energy[j] * 0.98) j--;
    return { time: Math.min(durationSec, (lo + j * rmsStep) / rate), energy: peak };
  }

  const refined = peakFrames.map((f) => ({ ...refineOnset(f), peak: f }));
  refined.sort((a, b) => a.time - b.time);
  const maxOnsetEnergy = Math.max(1e-9, ...refined.map((o) => o.energy));
  const onsetStrength = (o: { energy: number }) => clamp01(Math.sqrt(o.energy / maxOnsetEnergy));
  function rmsAtTime(timeSec: number): number {
    const s = Math.max(0, Math.round((timeSec - 0.02) * rate));
    const e = Math.min(nSamples, Math.round((timeSec + 0.02) * rate));
    let sum = 0;
    for (let i = s; i < e; i++) sum += data[i] * data[i];
    return sum / Math.max(1, e - s);
  }

  /* 音头两两间隔是最可靠的“节拍周期”证据：自相关常把强弱拍听成半速，
   * 间隔直方图不会——鼓点每 0.5 秒一下就是 120 BPM，不管重音在不在同一拍。
   * 用两两间隔而不是只取相邻，是为了漏掉一两下时仍能找回主周期。 */
  const gapTimes: number[] = [];
  for (let i = 0; i < refined.length; i++) {
    for (let j = i + 1; j < refined.length; j++) {
      const d = refined[j].time - refined[i].time;
      if (d < 0.18) continue;
      if (d > 2) break;
      gapTimes.push(d);
    }
  }
  gapTimes.sort((a, b) => a - b);
  let gapBpm = 0, gapConsistency = 0;
  if (gapTimes.length >= 8) {
    const binSec = 0.01;
    const bins: number[] = [];
    for (const g of gapTimes) {
      const bi = Math.round(g / binSec);
      bins[bi] = (bins[bi] ?? 0) + 1;
    }
    /* 平滑一格，避免同一周期被 9.9ms / 10.1ms 拆成两簇 */
    const smooth = bins.map((_, i) => (bins[i - 1] ?? 0) * 0.5 + (bins[i] ?? 0) + (bins[i + 1] ?? 0) * 0.5);
    let maxBin = 0;
    for (const c of smooth) if (c > maxBin) maxBin = c;
    let chosenBin = 0;
    for (let i = 0; i < smooth.length; i++) {
      if ((smooth[i] ?? 0) >= maxBin * 0.6 && (bins[i] ?? 0) >= 3) { chosenBin = i; break; }
    }
    if (maxBin > 0) {
      const target = chosenBin * binSec;
      const near = gapTimes.filter((g) => Math.abs(g - target) <= binSec * 1.2);
      const median = near[Math.floor(near.length / 2)] ?? target;
      gapConsistency = Math.min(1, near.length / Math.max(1, refined.length - 1));
      if (gapConsistency >= 0.25) {
        gapBpm = 60 / median;
        while (gapBpm > 180) gapBpm /= 2; /* 八分/十六分音符不算主拍 */
        if (gapBpm < 40) gapBpm = 0;
      }
    }
  }

  /* ---------- BPM：自相关打底，音头间隔校正半速/倍速 ---------- */
  const minLag = Math.max(2, Math.floor(envRate * 60 / 220));
  const maxLag = Math.min(frames - 2, Math.floor(envRate * 60 / 40));
  const ac = new Float32Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let num = 0, ea = 0, eb = 0;
    for (let i = lag; i < frames; i++) {
      const a = env[i], b = env[i - lag];
      num += a * b; ea += a * a; eb += b * b;
    }
    ac[lag] = num / (Math.sqrt(ea * eb) + 1e-9);
  }
  let bestLag = minLag;
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (ac[lag] > ac[bestLag]) bestLag = lag;
  }
  let autoBpm = 60 * envRate / bestLag;
  /* 自相关常在半速/倍速上并列：低于 70 试着翻倍，高于 180 试着减半 */
  if (autoBpm < 70 && bestLag % 2 === 0 && ac[bestLag / 2] > ac[bestLag] * 0.8) {
    bestLag /= 2; autoBpm = 60 * envRate / bestLag;
  }
  if (autoBpm > 180 && bestLag * 2 <= maxLag && ac[bestLag * 2] > ac[bestLag] * 0.8) {
    bestLag *= 2; autoBpm = 60 * envRate / bestLag;
  }
  const bpmSource: 'auto' | 'hint' = opts.bpmHint && opts.bpmHint >= 30 && opts.bpmHint <= 300 ? 'hint' : 'auto';
  let seedBpm = autoBpm;
  if (bpmSource === 'hint') seedBpm = opts.bpmHint!;
  else if (gapBpm && gapConsistency >= 0.25) seedBpm = gapBpm;

  /* 在种子附近取最贴合音头的整数 BPM；hint 时只微调 ±2 */
  let chosenBpm = Math.max(1, Math.round(seedBpm));
  let chosenPhase = 0;
  let bestScore = -1;
  const candidates: { bpm: number; score: number }[] = [];
  const lo = bpmSource === 'hint'
    ? Math.max(30, Math.round(seedBpm) - 2)
    : (gapBpm && gapConsistency >= 0.25 ? Math.max(40, Math.round(seedBpm * 0.9)) : 50);
  const hi = bpmSource === 'hint'
    ? Math.min(240, Math.round(seedBpm) + 2)
    : (gapBpm && gapConsistency >= 0.25 ? Math.min(220, Math.round(seedBpm * 1.1)) : 200);
  for (let cand = Math.round(lo); cand <= Math.round(hi); cand++) {
    const period = envRate * 60 / cand;
    if (period < 4 || period > frames) continue;
    let candBest = -1, candPhase = 0;
    const phaseMax = Math.max(1, Math.ceil(period));
    for (let p = 0; p < phaseMax; p++) {
      let s = 0, count = 0;
      for (let t = p; t < frames; t += period) {
        const i = Math.round(t);
        s += Math.max(env[i - 1] ?? 0, env[i], env[i + 1] ?? 0);
        count++;
      }
      const avg = s / Math.max(1, count);
      if (avg > candBest) { candBest = avg; candPhase = p; }
    }
    candidates.push({ bpm: cand, score: candBest });
    if (candBest > bestScore) { bestScore = candBest; chosenBpm = cand; chosenPhase = candPhase; }
  }
  candidates.sort((a, b) => b.score - a.score);

  let period = envRate * 60 / chosenBpm;
  let phase = chosenPhase;
  const periodSec = period / envRate;

  /* 用真实音头做一次线性拟合：把「整数 BPM」带来的长时间漂移拉回音频本身。
   * 例如实际 120.3 BPM，整数网格放 5 分钟会差半秒；拟合后每拍都还在鼓点上。 */
  const fitPairs: { k: number; time: number }[] = [];
  if (refined.length) {
    const tol = Math.min(0.06, periodSec * 0.2);
    for (let k = 0; ; k++) {
      const t = phase + k * period;
      if (t >= frames) break;
      const time = t / envRate;
      let nearest = Infinity, nearestTime = time;
      for (const o of refined) {
        const d = Math.abs(o.time - time);
        if (d < nearest) { nearest = d; nearestTime = o.time; }
        if (o.time > time + tol) break;
      }
      if (nearest <= tol) fitPairs.push({ k, time: nearestTime });
    }
  }
  if (fitPairs.length >= 5) {
    let sk = 0, st = 0, skk = 0, skt = 0;
    for (const p of fitPairs) { sk += p.k; st += p.time; skk += p.k * p.k; skt += p.k * p.time; }
    const n = fitPairs.length;
    const den = n * skk - sk * sk;
    if (Math.abs(den) > 1e-9) {
      const secPerBeat = (n * skt - sk * st) / den;
      const startSec = (st - secPerBeat * sk) / n;
      if (secPerBeat > 0.25 && secPerBeat < 2 && startSec >= -0.05) {
        period = secPerBeat * envRate;
        phase = startSec * envRate;
        chosenBpm = 60 / secPerBeat;
      }
    }
  }

  const beats: AnalysisBeat[] = [];
  let k = 0;
  for (let t = phase; t < frames; t += period, k++) {
    let time = t / envRate;
    if (time > durationSec + 0.05) break;
    /* 拍点如果正好压在真实音头上，就吸附过去：帧级对齐不吃网格的近似误差 */
    let matched = 0;
    for (const o of refined) {
      if (o.time > time + 1 / fps) break;
      if (Math.abs(o.time - time) <= 0.75 / fps) { time = o.time; matched = onsetStrength(o); break; }
    }
    const i = Math.round(t);
    const fallback = clamp01(Math.max(env[i - 1] ?? 0, env[i], env[i + 1] ?? 0));
    const raw = clamp01(Math.sqrt(rmsAtTime(time) / maxOnsetEnergy));
    const frame = Math.round(time * fps);
    beats.push({
      time: Number(time.toFixed(3)),
      frame,
      frameFloor: Math.floor(time * fps),
      frameCeil: Math.ceil(time * fps),
      deltaMs: Number(((frame / fps - time) * 1000).toFixed(1)),
      strength: Number(Math.max(matched, fallback, raw).toFixed(3)),
      beatInBar: 1
    });
  }
  /* 小节强拍看低频：底鼓/贝斯落在哪一拍，哪一拍就是 1。
   * 只看总响度会把军鼓所在的 2/4 拍误判成强拍。 */
  let downOffset = 0, downBest = -1;
  for (let o = 0; o < 4; o++) {
    let s = 0;
    for (let j = o; j < beats.length; j += 4) {
      const fi = Math.round(beats[j].time * envRate);
      s += Math.max(lowRaw[fi - 1] ?? 0, lowRaw[fi] ?? 0, lowRaw[fi + 1] ?? 0) + beats[j].strength * 0.2;
    }
    if (s > downBest) { downBest = s; downOffset = o; }
  }
  for (let j = 0; j < beats.length; j++) beats[j].beatInBar = ((j - downOffset) % 4 + 4) % 4 + 1;
  const downbeats = beats.filter((b) => b.beatInBar === 1);

  /* ---------- 音头：精修后的时间，直接作为硬切依据 ---------- */
  const rawOnsets: AnalysisOnset[] = refined.map((o) => {
    const frame = Math.round(o.time * fps);
    return {
      time: Number(o.time.toFixed(3)),
      frame,
      frameFloor: Math.floor(o.time * fps),
      frameCeil: Math.ceil(o.time * fps),
      deltaMs: Number(((frame / fps - o.time) * 1000).toFixed(1)),
      strength: Number(onsetStrength(o).toFixed(3))
    };
  });
  /* 上限 600 个：按强度取最强的，再按时间排回去 */
  const onsets = (rawOnsets.length > 600
    ? rawOnsets.slice().sort((a, b) => b.strength - a.strength).slice(0, 600).sort((a, b) => a.time - b.time)
    : rawOnsets);


  /* ---------- 画面用波形 + 三频段能量 ---------- */
  const waveN = 480;
  const waveform: number[] = [];
  let maxWave = 1e-6;
  for (let b = 0; b < waveN; b++) {
    const s = Math.floor(b * nSamples / waveN);
    const e = Math.min(nSamples, Math.floor((b + 1) * nSamples / waveN));
    let peak = 0;
    for (let i = s; i < e; i++) peak = Math.max(peak, Math.abs(data[i]));
    waveform.push(peak);
    maxWave = Math.max(maxWave, peak);
  }
  for (let i = 0; i < waveform.length; i++) waveform[i] = Number((waveform[i] / maxWave).toFixed(3));

  const stepSec = 0.5;
  const buckets = Math.max(1, Math.ceil(durationSec / stepSec));
  const spectrum = {
    stepSec,
    low: new Array(buckets).fill(0),
    mid: new Array(buckets).fill(0),
    high: new Array(buckets).fill(0)
  };
  const counts = new Array(buckets).fill(0);
  for (let f = 0; f < frames; f++) {
    const bi = Math.min(buckets - 1, Math.floor((f / envRate) / stepSec));
    spectrum.low[bi] += lowRaw[f];
    spectrum.mid[bi] += midRaw[f];
    spectrum.high[bi] += highRaw[f];
    counts[bi]++;
  }
  for (const key of ['low', 'mid', 'high'] as const) {
    let m = 1e-9;
    for (let i = 0; i < buckets; i++) {
      spectrum[key][i] /= Math.max(1, counts[i]);
      m = Math.max(m, spectrum[key][i]);
    }
    for (let i = 0; i < buckets; i++) spectrum[key][i] = Number((spectrum[key][i] / m).toFixed(3));
  }

  const acBest = ac[Math.round(bestLag)] ?? 0;
  const confidence = Number(Math.max(clamp01(acBest * 1.15), gapConsistency * 0.9).toFixed(3));
  const warnings: string[] = [];
  if (durationSec < 2) warnings.push('音频短于 2 秒，拍网格可能不稳');
  if (confidence < 0.35) warnings.push('节拍置信度低：优先用 onsets，或让用户给 bpm_hint / 手动标拍');
  if (!beats.length) warnings.push('没找到稳定拍点，请勿强行卡点');
  if (bpmSource === 'hint') warnings.push(`BPM 来自手动提示 ${chosenBpm}，相位仍按音频对齐`);

  return {
    ok: true,
    path: absPath,
    durationSec: Number(durationSec.toFixed(3)),
    sampleRate: buf.sampleRate,
    channels: buf.numberOfChannels,
    fps,
    bpm: Number(chosenBpm.toFixed(2)),
    bpmSource,
    confidence,
    beatsPerBar: 4,
    beatCount: beats.length,
    beats,
    beatFrames: beats.map((b) => b.frame),
    downbeats,
    onsets,
    onsetFrames: onsets.map((o) => o.frame),
    waveform,
    spectrum,
    warnings
  };
}
