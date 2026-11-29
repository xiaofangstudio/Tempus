import React, { useEffect, useState } from 'react';
import { api } from '../core/tauri';
import type { CompInfo } from '../core/types';
import { loadSettings, saveSettings, onSettings } from '../core/settings';
import { IconMcp, IconBook, IconInfo, IconMusic } from '../ui/icons';
import { AssetPanel } from './AssetPanel';

/* 右侧面板：工程信息 / MCP 接入 / 素材库 / 技能库（memo：播放时不随帧重渲染） */

type Props = {
  comps: CompInfo[];
  activeComp: string | null;
  onSelectComp: (id: string) => void;
  projectDir: string;
  /** 素材表刷新计数 */
  assetVersion: number;
  onAssetsChanged: () => void;
  onInsertSnippet: (code: string) => void;
  onToast: (msg: string) => void;
};

type SkillMeta = { name: string; file: string; desc: string };

function RightPanelsImpl({ comps, activeComp, onSelectComp, projectDir, assetVersion, onAssetsChanged, onInsertSnippet, onToast }: Props) {
  const [tab, setTab] = useState<'proj' | 'mcp' | 'assets' | 'skills'>('proj');
  const [mcp, setMcp] = useState<{ running: boolean; port: number; token: string }>({ running: false, port: 0, token: '' });
  const [port, setPort] = useState(8964);
  const [mcpMsg, setMcpMsg] = useState('');
  const [skills, setSkills] = useState<SkillMeta[]>([]);
  const [skillText, setSkillText] = useState<string | null>(null);
  const [skillName, setSkillName] = useState('');
  const [aiFollow, setAiFollow] = useState<boolean>(() => loadSettings().aiFollow);

  useEffect(() => {
    api.skillsList().then(setSkills).catch(() => setSkills([]));
    api.mcpStatus().then(setMcp).catch(() => {});
    return onSettings((s) => setAiFollow(s.aiFollow));
  }, []);

  const toggleMcp = async (): Promise<void> => {
    try {
      if (mcp.running) {
        await api.mcpStop();
        setMcp({ running: false, port: 0, token: '' });
        setMcpMsg('已停止');
      } else {
        const started = await api.mcpStart(port, projectDir);
        setMcp({ running: true, port: started.port, token: started.token });
        setMcpMsg(`已在 127.0.0.1:${started.port} 提供服务，口令已生成`);
      }
    } catch (e) { setMcpMsg(String(e)); }
  };

  const toggleAiFollow = (): void => {
    const next = !aiFollow;
    saveSettings({ aiFollow: next });
    setAiFollow(next);
    setMcpMsg(next
      ? 'AI 实况跟随已开启：AI 改文件时会把 Tempus 拉到前台并回放改动'
      : 'AI 实况跟随已关闭：AI 仍会改文件，但不再抢前台');
  };

  const openSkill = async (s: SkillMeta): Promise<void> => {
    const text = await api.skillsRead(s.file);
    setSkillName(s.name);
    setSkillText(text);
  };

  const configJson = JSON.stringify({
    mcpServers: {
      tempus: {
        url: `http://127.0.0.1:${mcp.port || port}/mcp`,
        ...(mcp.token ? { headers: { Authorization: `Bearer ${mcp.token}` } } : {})
      }
    }
  }, null, 2);

  const copyConfig = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(configJson);
      setMcpMsg('接入配置已复制');
    } catch {
      setMcpMsg('复制失败，请手动选中上面的配置');
    }
  };

  return (
    <div className="side-panels">
      <div className="sp-tabs">
        <div className={`sp-tab ${tab === 'proj' ? 'active' : ''}`} onClick={() => setTab('proj')}><IconInfo size={12} /> 工程</div>
        <div className={`sp-tab ${tab === 'mcp' ? 'active' : ''}`} onClick={() => setTab('mcp')}><IconMcp size={12} /> MCP</div>
        <div className={`sp-tab ${tab === 'assets' ? 'active' : ''}`} onClick={() => setTab('assets')}><IconMusic size={12} /> 素材</div>
        <div className={`sp-tab ${tab === 'skills' ? 'active' : ''}`} onClick={() => setTab('skills')}><IconBook size={12} /> 技能</div>
      </div>
      <div className="sp-body">
        {tab === 'proj' && (
          <>
            <div className="section-title">合成（registerComposition 注册）</div>
            {comps.length === 0 && <div style={{ color: 'var(--txt3)' }}>编译后显示</div>}
            {comps.map((c) => (
              <div key={c.id}
                className={`comp-item ${activeComp === c.id ? 'active' : ''}`}
                onClick={() => onSelectComp(c.id)}>
                <div>
                  <div className="comp-name">{c.id}</div>
                  <div className="comp-dim">{c.width}×{c.height} · {c.fps}fps · {c.durationInFrames}帧</div>
                </div>
              </div>
            ))}
            <div className="section-title" style={{ marginTop: 14 }}>工程路径</div>
            <div className="mono" style={{ color: 'var(--txt2)', wordBreak: 'break-all', fontSize: 11 }}>{projectDir}</div>
          </>
        )}

        {tab === 'mcp' && (
          <>
            <div style={{ marginBottom: 10 }}>
              <button className={`btn ${mcp.running ? '' : 'primary'}`} style={{ width: '100%' }} onClick={toggleMcp}>
                {mcp.running ? '停止 MCP 服务' : '启动 MCP 服务'}
              </button>
            </div>
            <div className="form-row">
              <label>端口</label>
              <input type="number" value={port} onChange={(e) => setPort(Number(e.target.value) || 8964)} disabled={mcp.running} />
            </div>
            {mcpMsg && <div style={{ color: mcp.running ? 'var(--ok)' : 'var(--txt2)', marginBottom: 10 }}>{mcpMsg}</div>}

            <div className="mcp-follow">
              <div className="mcp-follow-main">
                <b>AI 实况跟随</b>
                <span>AI 改文件时把 Tempus 拉到前台、切到那个文件，并用绿 + / 红 − 闪一下增删；点任意处或 5 秒收起。</span>
              </div>
              <button
                className={`switch ${aiFollow ? 'on' : ''}`}
                role="switch"
                aria-checked={aiFollow}
                title={aiFollow ? '关闭 AI 实况跟随' : '开启 AI 实况跟随'}
                onClick={toggleAiFollow}
              >
                <span className="switch-knob" />
              </button>
            </div>

            <div className="section-title">接入方法（给 AI 用）</div>
            <p style={{ color: 'var(--txt2)', fontSize: 12 }}>
              在支持 MCP 的 AI 客户端（如 Trae / Claude）里加入以下配置，AI 即可直接读写本工程、列出合成、发起渲染。口令随服务启动生成，停止即失效：
            </p>
            <pre className="mono" style={{ background: 'var(--field)', padding: 10, borderRadius: 8, fontSize: 11, overflowX: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0, userSelect: 'text', border: '1px solid var(--line)' }}>{configJson}</pre>
            <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
              <button className="btn ghost small" onClick={() => void copyConfig()}>复制接入配置</button>
              {mcp.token && <button className="btn ghost small" onClick={() => void navigator.clipboard.writeText(mcp.token).then(() => setMcpMsg('口令已复制')).catch(() => setMcpMsg('复制失败'))}>只复制口令</button>}
            </div>
            <div className="set-hint" style={{ marginTop: 8 }}>
              客户端不支持 headers 时，把 URL 改成 <span className="mono">http://127.0.0.1:{mcp.port || port}/mcp?token={mcp.token || '<口令>'}</span>。
            </div>
            <div className="section-title" style={{ marginTop: 10 }}>提供 18 个工具</div>
            <div style={{ color: 'var(--txt2)', fontSize: 12, lineHeight: 1.9 }}>
              project_info · list_files · read_file · write_file · create_file · get_compositions · set_frame · set_theme · render_video · export_still · sequencer_render · list_assets · analyze_audio · import_asset · delete_file · rename_file · list_skills · read_skill
            </div>
          </>
        )}

        {tab === 'assets' && (
          <AssetPanel
            projectDir={projectDir}
            version={assetVersion}
            onChanged={onAssetsChanged}
            onInsert={onInsertSnippet}
            onToast={onToast}
          />
        )}

        {tab === 'skills' && (
          <>
            {skillText ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                  <b>{skillName}</b>
                  <button className="btn ghost" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => setSkillText(null)}>返回</button>
                </div>
                <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 11.5, color: 'var(--txt2)', userSelect: 'text', fontFamily: 'inherit' }}>{skillText}</pre>
              </>
            ) : (
              <>
                <div className="section-title">内置技能 · 共 {skills.length} 个</div>
                {skills.map((s) => (
                  <div key={s.file} className="skill-item" onClick={() => openSkill(s)}>
                    <div className="skill-name">{s.name}</div>
                    <div className="skill-desc">{s.desc}</div>
                  </div>
                ))}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export const RightPanels = React.memo(RightPanelsImpl);
