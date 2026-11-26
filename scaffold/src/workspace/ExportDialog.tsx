import React, { useEffect, useState } from 'react';
import { api } from '../core/tauri';
import type { CompInfo, RenderProgress } from '../core/types';
import type { ResumeInfo } from '../core/tauri';
import { mixTimelineWav, bytesToBase64, type AudioClip } from '../core/audio';
import { loadSettings, saveSettings } from '../core/settings';
import { RenderBar } from '../ui/RenderBar';
import { IconClose, IconMusic, IconLayers } from '../ui/icons';

/* 导出对话框：合成选择、画质、输出路径、音频混流、并行渲染。
 * 音频不再"没有"：导出前由 OfflineAudioContext 把整条时间线混成 WAV，
 * 再交给 ffmpeg 与逐帧画面合并。 */

type Props = {
  comp: CompInfo;
  projectDir: string;
  buildHtml: (compId: string) => Promise<string>;
  /** 预览 iframe 的 window（取音频描述 + 采样音量包络） */
  getPreviewWindow: () => Window | null;
  /** 工程里是否存在音频素材 */
  hasAudio: boolean;
  progress: RenderProgress | null;
  onClose: () => void;
};

export function ExportDialog({ comp, projectDir, buildHtml, getPreviewWindow, hasAudio, progress, onClose }: Props) {
  const [crf, setCrf] = useState(20);
  const [outPath, setOutPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [withAudio, setWithAudio] = useState(hasAudio);
  /* 并行是默认路径 —— 分段同时渲染本来就是这个应用该有的样子。
   * 只有机器很弱或想复现问题时才需要现场关掉。 */
  const [parallel, setParallel] = useState(() => loadSettings().parallelRender);
  const [parallelN, setParallelN] = useState(() => loadSettings().parallelCount || 4);
  const [fastFrames, setFastFrames] = useState(true);
  const [dev, setDev] = useState<{ cores: number; suggestParallel: number } | null>(null);
  const [stage, setStage] = useState('');
  const [audioPct, setAudioPct] = useState(0);
  /* 断点重续：打开对话框先探一次上次的检查点 */
  const [resumeInfo, setResumeInfo] = useState<ResumeInfo | null>(null);
  const [resumeOn, setResumeOn] = useState(true);

  useEffect(() => {
    api.sysInfo().then((i) => setDev({ cores: i.cores, suggestParallel: i.suggestParallel })).catch(() => {});
  }, []);

  /* 探一下有没有上次没渲完的检查点；画质 / 并行路数改了就是另一把 key，重新探。
   * 防抖 220ms，避免拖动 CRF 滑块时连续调用。 */
  useEffect(() => {
    let alive = true;
    const t = window.setTimeout(() => {
      void (async () => {
        try {
          const html = await buildHtml(comp.id);
          if (!alive) return;
          const info = await api.renderProbe({
            projectDir, html, comp, crf,
            fastFrames,
            parallel: parallel ? parallelN : 1
          });
          if (alive) {
            setResumeInfo(info);
            setResumeOn(!!info);
          }
        } catch { /* 探测失败不影响正常导出 */ }
      })();
    }, 220);
    return () => { alive = false; window.clearTimeout(t); };
  }, [comp.id, comp.width, comp.height, comp.fps, comp.durationInFrames, crf, fastFrames, parallel, parallelN, projectDir, buildHtml]);

  /* 把预览里的音频离线混成 WAV 临时文件，返回路径 */
  const buildAudioTrack = async (): Promise<string | null> => {
    const win = getPreviewWindow() as any;
    if (!win || typeof win.__collectAudio !== 'function') return null;
    win.__setPlaying?.(false);
    const clips: AudioClip[] = (win.__collectAudio() || []).filter((c: AudioClip) => !!c.src);
    if (clips.length === 0) return null;

    setStage('离线混音');
    setAudioPct(0);
    const wav = await mixTimelineWav({
      clips,
      totalFrames: comp.durationInFrames,
      fps: comp.fps,
      sampleStep: 3,
      sampleVolumes: async (f: number) => {
        win.__seek(f);
        return win.__audioVolumes?.() ?? [];
      },
      onProgress: (d, t) => setAudioPct(t ? Math.round((d / t) * 100) : 0)
    });
    const tmp = projectDir.replace(/[\\/]+$/, '') + '/out/.tempus-audio.wav';
    await api.fsWriteBytes(tmp, bytesToBase64(wav));
    setStage('混音完成');
    return tmp;
  };

  const start = async (): Promise<void> => {
    setBusy(true); setError(''); setDone('');
    try {
      let target = outPath;
      if (!target) target = projectDir + '/out/' + comp.id + '.mp4';
      const html = await buildHtml(comp.id);

      let audioPath: string | null = null;
      if (withAudio) {
        try { audioPath = await buildAudioTrack(); }
        catch (e) { setError('音频混流失败，将导出无声视频：' + String(e)); }
      }

      setStage('逐帧渲染');
      const real = await api.renderExport({
        html, comp, outPath: target, crf, projectDir,
        audioPath,
        parallel: parallel ? parallelN : 1,
        fastFrames,
        resume: resumeOn
      });
      setDone(real);
      setResumeInfo(null);
    } catch (e) {
      setError(String(e));
      // 取消 / 失败后刷新断点提示，让用户看到「已保存到百分之几」
      try {
        const html2 = await buildHtml(comp.id);
        setResumeInfo(await api.renderProbe({
          projectDir, html: html2, comp, crf,
          fastFrames, parallel: parallel ? parallelN : 1
        }));
      } catch { /* ignore */ }
    } finally {
      setBusy(false);
      setStage('');
    }
  };

  const discardResume = async (): Promise<void> => {
    try {
      const html = await buildHtml(comp.id);
      await api.renderDiscard({
        projectDir, html, comp, crf,
        fastFrames, parallel: parallel ? parallelN : 1
      });
      setResumeInfo(null);
      setResumeOn(true);
    } catch (e) { setError(String(e)); }
  };

  const chooseFile = async (): Promise<void> => {
    const p = await api.pickSaveFile('选择输出位置', comp.id + '.mp4', 'mp4');
    if (p) setOutPath(p);
  };

  /* busy 覆盖整趟导出（renderExport 返回即结束）。
   * 旧写法还看 progress.done，取消后父组件留下的最后一条进度仍是 done=false，
   * 对话框会一直卡在“取消渲染”，连关闭和重新开始都点不了。 */
  const rendering = busy;

  return (
    <div className="modal-mask" onClick={rendering ? undefined : onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3>导出 MP4</h3>
          {!rendering && <button className="icon-btn" onClick={onClose}><IconClose /></button>}
        </div>

        <div className="form-row">
          <label>合成</label>
          <div className="grow"><b>{comp.id}</b> · {comp.width}×{comp.height} · {comp.fps}fps · {comp.durationInFrames} 帧</div>
        </div>
        <div className="form-row">
          <label>画质 CRF</label>
          <input type="range" min={14} max={30} value={crf} onChange={(e) => setCrf(Number(e.target.value))} className="grow" disabled={rendering} />
          <span className="mono" style={{ width: 34, textAlign: 'right' }}>{crf}</span>
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--txt3)', margin: '-6px 0 12px 94px' }}>数值越小画质越高、文件越大（14 近无损，23 常用）</div>

        <div className="form-row">
          <label>音轨</label>
          <label className={`switch-row ${!hasAudio ? 'dis' : ''}`}>
            <input type="checkbox" checked={withAudio} disabled={!hasAudio || rendering} onChange={(e) => setWithAudio(e.target.checked)} />
            <IconMusic size={13} />
            <span>{hasAudio ? '把音频混进视频（离线混音）' : '工程里没有音频素材'}</span>
          </label>
        </div>

        <div className="form-row">
          <label>并行</label>
          <label className="switch-row">
            <input type="checkbox" checked={parallel} disabled={rendering}
              onChange={(e) => { setParallel(e.target.checked); saveSettings({ parallelRender: e.target.checked }); }} />
            <IconLayers size={13} />
            <span>分段并行渲染（默认开）</span>
          </label>
          {parallel && (
            <>
              <input type="number" min={2} max={8} value={parallelN} disabled={rendering}
                onChange={(e) => {
                  const n = Math.max(2, Math.min(8, Number(e.target.value) || 4));
                  setParallelN(n); saveSettings({ parallelCount: n });
                }}
                style={{ width: 62 }} />
              <span style={{ fontSize: 11.5, color: 'var(--txt3)' }}>路</span>
              {dev && <span style={{ fontSize: 11.5, color: 'var(--txt3)' }}>· 本机 {dev.cores} 核，建议 {dev.suggestParallel} 路</span>}
            </>
          )}
        </div>
        <div className="form-row">
          <label>极速</label>
          <label className="switch-row">
            <input type="checkbox" checked={fastFrames} disabled={rendering} onChange={(e) => setFastFrames(e.target.checked)} />
            <span>高速截图（JPEG 92 质量，比无损 PNG 快得多；追求逐像素无损再关掉）</span>
          </label>
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--txt3)', margin: '-6px 0 12px 94px' }}>
          每一路独立无头浏览器 + 独立 ffmpeg，分段同时渲染完再拼接；进度条会分别显示每一路
        </div>

        {resumeInfo && !done && (
          <div className="resume-box">
            <div className="resume-head">
              <span className="resume-badge">断点</span>
              <span>
                上次渲染中断在 {Math.round((resumeInfo.done / Math.max(1, resumeInfo.total)) * 100)}%
                （{resumeInfo.done}/{resumeInfo.total} 帧已落盘）
              </span>
            </div>
            <label className="resume-check">
              <input type="checkbox" checked={resumeOn} disabled={rendering} onChange={(e) => setResumeOn(e.target.checked)} />
              <span>接着上次继续渲染（跳过已完成的分段，从断点帧续上）</span>
            </label>
            <div className="resume-foot">
              <span>不续渲就从第 0 帧重来；已落盘的帧留在工程断点目录里</span>
              <button className="btn ghost small" disabled={rendering} onClick={() => void discardResume()}>丢弃断点</button>
            </div>
          </div>
        )}

        <div className="form-row">
          <label>输出到</label>
          <input type="text" className="grow mono" placeholder={projectDir + '/out/' + comp.id + '.mp4'}
            value={outPath} onChange={(e) => setOutPath(e.target.value)} disabled={rendering} />
          <button className="btn" onClick={chooseFile} disabled={rendering}>浏览</button>
        </div>

        {rendering && stage === '离线混音' && (
          <>
            <div className="progress-track"><div style={{ width: `${audioPct}%` }} /></div>
            <div style={{ fontSize: 12, color: 'var(--txt2)' }}>离线混音 {audioPct}%（采样音量包络）</div>
          </>
        )}
        {(rendering || done || error) && stage !== '离线混音' && (
          <RenderBar p={progress} variant="full" fps={comp.fps} />
        )}
        {done && <div style={{ color: 'var(--ok)', fontSize: 13, margin: '8px 0' }}>导出完成：{done}</div>}
        {error && <div style={{ color: 'var(--danger)', fontSize: 12.5, margin: '8px 0', whiteSpace: 'pre-wrap' }}>{error}</div>}

        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 14 }}>
          {rendering
            ? <button className="btn" onClick={() => api.renderCancel()}>取消渲染</button>
            : <>
              {done && <button className="btn" onClick={() => api.openPath(done)}>播放成片</button>}
              {done && <button className="btn" onClick={() => api.openPath(done.replace(/[\\/][^\\/]+$/, ''))}>打开所在文件夹</button>}
              <button className="btn" onClick={onClose}>关闭</button>
              <button className="btn primary" onClick={start}>开始导出</button>
            </>}
        </div>
      </div>
    </div>
  );
}
