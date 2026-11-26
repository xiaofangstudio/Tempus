import React, { useEffect, useState } from 'react';
import { loadSettings, saveSettings, type Settings, type Density, type Theme } from '../core/settings';
import { api, type SecurityStatus } from '../core/tauri';
import { askPassword } from '../ui/dialog';
import { isUnlocked, lockSession } from '../core/security';
import type { CompInfo, DoctorItem } from '../core/types';
import { APP_VERSION } from '../core/version';
import { IconLock, IconSettings } from '../ui/icons';

/* 偏好设置：编辑器 / 渲染设备与并行 / 界面密度。写入即生效并持久化。 */

function Switch({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      className={`switch ${on ? 'on' : ''}`}
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
    >
      <span className="switch-knob" />
    </button>
  );
}

const SHORTCUTS: [string, string][] = [
  ['命令面板', 'Ctrl+Shift+P'],
  ['全局搜索', 'Ctrl+Shift+F'],
  ['保存全部', 'Ctrl+S'],
  ['编译刷新', 'Ctrl+R'],
  ['导出视频', 'Ctrl+E'],
  ['终端', 'Ctrl+`'],
  ['播放 / 暂停', '空格'],
  ['逐帧', '← / →']
];

type Props = {
  projectDir: string;
  /** 当前工程已编译的导出文档；没有就只做环境体检 */
  getSmokeDoc: () => Promise<{ html: string; comp: CompInfo } | null>;
};

export function SettingsPanel({ projectDir, getSmokeDoc }: Props) {
  const [s, setS] = useState<Settings>(() => loadSettings());
  const [dev, setDev] = useState<{
    cpu: string; cores: number; memGB: number; gpu: string; os: string; suggestParallel: number;
  } | null>(null);
  const [doctor, setDoctor] = useState<DoctorItem[] | null>(null);
  const [doctorBusy, setDoctorBusy] = useState(false);
  const [logs, setLogs] = useState<{ dir: string; lastCrash: { path: string; text: string } | null } | null>(null);
  const [logMsg, setLogMsg] = useState('');

  /* —— 工程密码 —— */
  const [sec, setSec] = useState<SecurityStatus | null>(null);
  const [secMode, setSecMode] = useState<'set' | 'change' | 'remove' | null>(null);
  const [secMsg, setSecMsg] = useState('');
  const [secBusy, setSecBusy] = useState(false);
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [hint, setHint] = useState('');
  const [onOpen, setOnOpen] = useState(true);
  const [onExport, setOnExport] = useState(true);

  useEffect(() => {
    let alive = true;
    api.lockStatus(projectDir)
      .then((v) => { if (alive) setSec(v); })
      .catch(() => { if (alive) setSec({ enabled: false, hint: '', requireOnOpen: true, protectExport: true, updatedAt: '' }); });
    return () => { alive = false; };
  }, [projectDir]);

  const pwLen = newPw.length;
  const pwMixed = /[A-Za-z]/.test(newPw) && /\d/.test(newPw);
  const pwSymbol = /[^A-Za-z0-9]/.test(newPw);
  const pwValid = pwLen >= 8 && pwLen <= 64 && pwMixed;
  const pwScore = [pwLen >= 8, pwMixed, pwSymbol, pwLen >= 12].filter(Boolean).length;

  const openSecMode = (mode: 'set' | 'change' | 'remove'): void => {
    setSecMode(mode);
    setCurPw(''); setNewPw(''); setConfirmPw('');
    setHint(sec?.hint ?? '');
    setOnOpen(sec?.requireOnOpen ?? true);
    setOnExport(sec?.protectExport ?? true);
    setSecMsg('');
  };

  const submitSec = async (): Promise<void> => {
    if (secBusy || !secMode) return;
    setSecMsg('');
    if (secMode === 'remove') {
      if (!curPw) { setSecMsg('请输入当前密码'); return; }
      setSecBusy(true);
      try {
        const st = await api.lockDisable(projectDir, curPw);
        setSec(st); setSecMode(null); lockSession(projectDir);
        setSecMsg('工程密码已移除');
      } catch (e) { setSecMsg(String(e)); }
      finally { setSecBusy(false); }
      return;
    }
    if (!pwValid) { setSecMsg('密码至少 8 位，且必须同时包含字母和数字'); return; }
    if (newPw !== confirmPw) { setSecMsg('两次输入的新密码不一致'); return; }
    if (sec?.enabled && !curPw) { setSecMsg('请先输入当前密码'); return; }
    setSecBusy(true);
    try {
      const st = await api.lockSet({
        projectDir,
        currentPassword: sec?.enabled ? curPw : null,
        newPassword: newPw,
        hint,
        requireOnOpen: onOpen,
        protectExport: onExport
      });
      setSec(st); setSecMode(null);
      setCurPw(''); setNewPw(''); setConfirmPw('');
      setSecMsg(sec?.enabled ? '密码已更新' : '工程密码已开启');
    } catch (e) { setSecMsg(String(e)); }
    finally { setSecBusy(false); }
  };

  /* 已设密码时，两个保护开关单独也能改：现场验一次当前密码，不改密码本体 */
  const toggleOption = async (which: 'open' | 'export'): Promise<void> => {
    if (!sec?.enabled) return;
    const pw = await askPassword({
      title: which === 'open' ? '修改打开验证' : '修改导出验证',
      label: '需要验证当前密码',
      hint: sec.hint ? `密码提示：${sec.hint}` : '',
      okText: '验证'
    });
    if (!pw) return;
    const ro = which === 'open' ? !sec.requireOnOpen : sec.requireOnOpen;
    const pe = which === 'export' ? !sec.protectExport : sec.protectExport;
    try {
      const st = await api.lockOptions(projectDir, pw, ro, pe);
      setSec(st);
      setSecMsg('保护选项已保存');
    } catch (e) { setSecMsg(String(e)); }
  };

  /* 设备信息只查询一次（Rust 侧有缓存） */
  useEffect(() => {
    let alive = true;
    api.sysInfo()
      .then((d) => { if (alive) setDev(d); })
      .catch(() => { /* 拿不到就显示 — */ });
    api.logsInfo()
      .then((v) => { if (alive) setLogs(v); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  const refreshLogs = async (): Promise<void> => {
    setLogMsg('');
    try { setLogs(await api.logsInfo()); } catch (e) { setLogMsg(String(e)); }
  };

  const patch = (p: Partial<Settings>): void => {
    const next = saveSettings(p);
    setS(next);
  };

  const runDoctor = async (): Promise<void> => {
    setDoctorBusy(true);
    setDoctor(null);
    try {
      const doc = await getSmokeDoc();
      const res = await api.doctor(projectDir, doc?.html ?? null, doc?.comp ?? null);
      setDoctor(res);
    } catch (e) {
      setDoctor([{ ok: false, label: '自检没能跑起来', detail: String(e) }]);
    } finally {
      setDoctorBusy(false);
    }
  };

  return (
    <div className="explorer settings-panel">
      <div className="explorer-head">
        <span>设置</span>
        <span style={{ flex: 1 }} />
        <IconSettings size={13} />
      </div>

      <div className="settings-body">
        <div className="set-group">
          <div className="set-label">编辑器</div>

          <div className="set-row">
            <span className="set-name">字号</span>
            <div className="set-inline">
              <input
                type="range" min={11} max={20} step={0.5}
                value={s.fontSize}
                onChange={(e) => patch({ fontSize: Number(e.target.value) })}
              />
              <span className="set-val mono">{s.fontSize}px</span>
            </div>
          </div>

          <div className="set-row">
            <span className="set-name">自动换行</span>
            <Switch on={s.wordWrap} onChange={(v) => patch({ wordWrap: v })} />
          </div>

          <div className="set-row">
            <span className="set-name">代码小地图</span>
            <Switch on={s.minimap} onChange={(v) => patch({ minimap: v })} />
          </div>

          <div className="set-row">
            <span className="set-name">自动保存</span>
            <Switch on={s.autoSave} onChange={(v) => patch({ autoSave: v })} />
          </div>
        </div>

        <div className="set-group">
          <div className="set-label">AI 实况</div>
          <div className="set-row">
            <span className="set-name">AI 实况跟随</span>
            <Switch on={s.aiFollow} onChange={(v) => patch({ aiFollow: v })} />
          </div>
          <div className="set-hint">
            AI 经 MCP 改文件时，把 Tempus 拉到前台、切到那个文件，并用绿色 <b>+</b> / 红色 <b>−</b> 闪一下增删。
            回放只读，5 秒后或点任意位置自动收起。
          </div>
        </div>

        <div className="set-group">
          <div className="set-label sec-label"><IconLock size={12} /> 工程密码</div>

          {!sec ? (
            <div className="set-hint">读取中……</div>
          ) : (
            <>
              <div className="sec-status">
                <span className={`sec-dot ${sec.enabled ? 'on' : ''}`} />
                <span>{sec.enabled ? '已开启密码保护' : '未开启密码保护'}</span>
                {sec.enabled && isUnlocked(projectDir) && <span className="sec-chip">本次会话已解锁</span>}
              </div>
              {sec.enabled && (
                <div className="set-hint">
                  {sec.hint ? `提示：${sec.hint}` : '没有设置密码提示'}
                  {sec.updatedAt ? ` · 更新于 ${sec.updatedAt}` : ''}
                </div>
              )}

              {sec.enabled && (
                <>
                  <div className="set-row">
                    <span className="set-name">打开工程需密码</span>
                    <Switch on={sec.requireOnOpen} onChange={() => void toggleOption('open')} />
                  </div>
                  <div className="set-row">
                    <span className="set-name">导出工程包需密码</span>
                    <Switch on={sec.protectExport} onChange={() => void toggleOption('export')} />
                  </div>
                  <div className="sec-links">
                    <button className="btn ghost small" onClick={() => openSecMode('change')}>修改密码</button>
                    <button className="btn ghost small" onClick={() => openSecMode('remove')}>移除密码</button>
                    {isUnlocked(projectDir) && (
                      <button
                        className="btn ghost small"
                        onClick={() => { lockSession(projectDir); setSecMsg('已锁定：下次打开该工程需重新输入密码'); }}
                      >
                        锁定本次会话
                      </button>
                    )}
                  </div>
                </>
              )}

              {!sec.enabled && (
                <>
                  <div className="set-hint">
                    给工程加一道本地门：密码只存摘要、不上传；打开工程与导出工程包都可分别要求验证。
                  </div>
                  <button className="btn small primary" onClick={() => openSecMode('set')}>设置工程密码</button>
                </>
              )}

              {secMode && (
                <div className="pw-form">
                  <div className="pw-form-title">
                    {secMode === 'set' ? '设置密码' : secMode === 'change' ? '修改密码' : '移除密码'}
                  </div>
                  <div className="pw-rules">
                    {secMode === 'remove'
                      ? '移除后打开工程不再需要密码，工程包也不再受保护。'
                      : '至少 8 位，同时包含字母和数字；建议再加符号。'}
                  </div>

                  {sec?.enabled && secMode !== 'set' && (
                    <input
                      className="dialog-input" type="password" placeholder="当前密码"
                      autoComplete="off" value={curPw} onChange={(e) => setCurPw(e.target.value)}
                    />
                  )}

                  {secMode !== 'remove' && (
                    <>
                      <input
                        className="dialog-input" type="password" placeholder="新密码（至少 8 位）"
                        autoComplete="off" value={newPw} onChange={(e) => setNewPw(e.target.value)}
                      />
                      {pwLen > 0 && (
                        <>
                          <div className="pw-meter">
                            {[0, 1, 2, 3].map((i) => (
                              <i key={i} className={i < pwScore ? `on s${pwScore}` : ''} />
                            ))}
                            <span>{['太弱', '偏弱', '可用', '较强'][Math.max(0, pwScore - 1)]}</span>
                          </div>
                          <div className="pw-checks">
                            <span className={pwLen >= 8 ? 'ok' : ''}>8 位以上</span>
                            <span className={pwMixed ? 'ok' : ''}>字母 + 数字</span>
                            <span className={pwSymbol ? 'ok' : ''}>含符号</span>
                          </div>
                        </>
                      )}
                      <input
                        className="dialog-input" type="password" placeholder="再输一次新密码"
                        autoComplete="off" value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)}
                      />
                      <input
                        className="dialog-input" placeholder="密码提示（可选，会显示在解锁页）"
                        maxLength={60} value={hint} onChange={(e) => setHint(e.target.value)}
                      />
                      <div className="set-row">
                        <span className="set-name">打开工程需密码</span>
                        <Switch on={onOpen} onChange={setOnOpen} />
                      </div>
                      <div className="set-row">
                        <span className="set-name">导出工程包需密码</span>
                        <Switch on={onExport} onChange={setOnExport} />
                      </div>
                    </>
                  )}

                  {secMsg && <div className={`pw-msg ${/失败|不正确|不能|请输入|至少|不一致/.test(secMsg) ? 'bad' : 'ok'}`}>{secMsg}</div>}
                  <div className="pw-actions">
                    <button className="btn ghost small" onClick={() => setSecMode(null)} disabled={secBusy}>取消</button>
                    <button
                      className={`btn small ${secMode === 'remove' ? 'danger' : 'primary'}`}
                      onClick={() => void submitSec()}
                      disabled={secBusy || (secMode === 'remove' && !curPw)}
                    >
                      {secBusy ? '处理中…' : secMode === 'remove' ? '确认移除' : '保存'}
                    </button>
                  </div>
                </div>
              )}

              {!secMode && secMsg && <div className="pw-msg ok">{secMsg}</div>}
            </>
          )}
        </div>

        <div className="set-group">
          <div className="set-label">渲染（设备）</div>
          <div className="set-device">
            <div className="set-dev-row"><span>处理器</span><b title={dev?.cpu}>{dev?.cpu ?? '读取中……'}</b></div>
            <div className="set-dev-row"><span>核心 / 线程</span><b>{dev ? `${dev.cores} 线程` : '—'}</b></div>
            <div className="set-dev-row"><span>内存</span><b>{dev && dev.memGB > 0 ? `${dev.memGB} GB` : '—'}</b></div>
            <div className="set-dev-row"><span>显卡</span><b title={dev?.gpu}>{dev?.gpu ?? '—'}</b></div>
            <div className="set-dev-row"><span>系统</span><b>{dev?.os ?? '—'}</b></div>
          </div>

          <div className="set-row">
            <span className="set-name">默认并行渲染</span>
            <Switch on={s.parallelRender} onChange={(v) => patch({ parallelRender: v })} />
          </div>

          <div className="set-row">
            <span className="set-name">并行路数</span>
            <div className="set-inline">
              <input
                type="range" min={2} max={8} step={1}
                value={s.parallelCount}
                onChange={(e) => patch({ parallelCount: Number(e.target.value) })}
              />
              <span className="set-val mono">{s.parallelCount}</span>
            </div>
          </div>
          {dev && (
            <div className="set-hint">
              按本机 {dev.cores} 线程估算，建议 {dev.suggestParallel} 路；路数太多反而抢 CPU。
              <button className="btn ghost small" style={{ marginLeft: 8 }}
                onClick={() => patch({ parallelRender: true, parallelCount: dev.suggestParallel })}>
                用建议值
              </button>
            </div>
          )}
        </div>

        <div className="set-group">
          <div className="set-label">出片自检</div>
          <div className="set-hint">
            不只看参数：会用当前工程真渲 3 帧、编出 MP4 再验大小，几秒钟就能确认「这条片子现在到底能不能出」。
          </div>
          <div className="set-row">
            <span className="set-name">环境与试渲</span>
            <button className="btn small primary" disabled={doctorBusy} onClick={() => void runDoctor()}>
              {doctorBusy ? '正在试渲……' : '运行自检'}
            </button>
          </div>
          {doctor && (
            <div className="doctor-list">
              {doctor.map((it, i) => (
                <div className={`doctor-item ${it.ok ? 'ok' : 'bad'}`} key={i}>
                  <span className="doctor-mark">{it.ok ? '✓' : '✗'}</span>
                  <span className="doctor-label">{it.label}</span>
                  <span className="doctor-detail mono" title={it.detail}>{it.detail}</span>
                </div>
              ))}
            </div>
          )}
          {doctor && doctor.some((d) => !d.ok) && (
            <div className="set-hint doctor-warn">
              有项目没过：先看「试渲 3 帧」那条的明细，里面带 ffmpeg 原始报错，照着改就行。
            </div>
          )}
        </div>

        <div className="set-group">
          <div className="set-label">诊断 / 崩溃日志</div>
          <div className="set-hint">
            前端异常、React 渲染异常、后端 panic 都会自动写成本机日志；闪退后先来这里。
          </div>
          <div className="mono" style={{ fontSize: 11, color: 'var(--txt2)', wordBreak: 'break-all', marginBottom: 8 }}>
            {logs?.dir ?? '读取中……'}
          </div>
          <div className="set-row">
            <span className="set-name">日志目录</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button className="btn ghost small" onClick={() => void api.logsOpen().catch((e) => setLogMsg(String(e)))}>打开文件夹</button>
              <button className="btn ghost small" onClick={() => void refreshLogs()}>刷新</button>
            </div>
          </div>
          {logMsg && <div className="set-hint">{logMsg}</div>}
          {logs?.lastCrash ? (
            <div style={{ marginTop: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <b style={{ color: 'var(--danger, #e5484d)', fontSize: 12 }}>上次崩溃</b>
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--txt3)', wordBreak: 'break-all' }}>{logs.lastCrash.path}</span>
              </div>
              <pre className="mono" style={{
                marginTop: 6, maxHeight: 150, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-all',
                fontSize: 10.5, lineHeight: 1.55, background: 'var(--field)', border: '1px solid var(--line)',
                borderRadius: 8, padding: 8, color: 'var(--txt2)'
              }}>{logs.lastCrash.text.slice(0, 2000)}</pre>
            </div>
          ) : (
            <div className="set-hint" style={{ marginTop: 6 }}>没有崩溃记录。</div>
          )}
        </div>

        <div className="set-group">
          <div className="set-label">界面</div>
          <div className="set-row">
            <span className="set-name">主题</span>
            <div className="seg">
              {(['light', 'dark'] as Theme[]).map((t) => (
                <button
                  key={t}
                  className={`seg-btn ${s.theme === t ? 'active' : ''}`}
                  onClick={() => patch({ theme: t })}
                >
                  {t === 'light' ? '浅色' : '暗色'}
                </button>
              ))}
            </div>
          </div>
          <div className="set-row">
            <span className="set-name">密度</span>
            <div className="seg">
              {(['comfortable', 'compact'] as Density[]).map((d) => (
                <button
                  key={d}
                  className={`seg-btn ${s.density === d ? 'active' : ''}`}
                  onClick={() => patch({ density: d })}
                >
                  {d === 'comfortable' ? '舒适' : '紧凑'}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="set-group">
          <div className="set-label">快捷键</div>
          <div className="set-keys">
            {SHORTCUTS.map(([name, key]) => (
              <div className="set-key" key={name}>
                <span>{name}</span>
                <b>{key}</b>
              </div>
            ))}
          </div>
        </div>

        <div className="set-about mono">Tempus v{APP_VERSION} · 小方工作室 · MIT</div>
      </div>
    </div>
  );
}
