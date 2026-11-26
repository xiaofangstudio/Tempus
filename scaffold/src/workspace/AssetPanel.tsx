import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../core/tauri';
import { listMediaEntries, mediaUrl, mediaKind, importMediaFiles, type MediaEntry, type MediaKind } from '../core/media';
import { askConfirm } from '../ui/dialog';
import { IconMusic, IconFilm, IconFile, IconUpload, IconTrash, IconFolder, IconPlus, IconRefresh, IconClose } from '../ui/icons';

/* 工程素材库：把 assets/ 里真实存在的文件当一等公民。
 * 缩略图预览、批量导入、点一下把 staticFile() 代码插入光标处。
 * 旧版只有文件树，用户得自己记住路径再手写 staticFile()，图片素材几乎是隐形的。 */

type Props = {
  projectDir: string;
  /** refreshMedia 每次完成 +1，面板据此重新扫描 */
  version: number;
  onChanged: () => void;
  onInsert: (code: string) => void;
  onToast: (msg: string) => void;
};

const EXT_FILTER = ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'svg', 'mp4', 'webm', 'woff', 'woff2', 'ttf', 'otf'];
const FILTERS: { id: 'all' | MediaKind; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'image', label: '图片' },
  { id: 'audio', label: '音频' },
  { id: 'video', label: '视频' },
  { id: 'font', label: '字体' }
];

function sizeText(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function kindLabel(k: MediaKind): string {
  return k === 'image' ? '图片' : k === 'audio' ? '音频' : k === 'video' ? '视频' : '字体';
}

function kindIcon(k: MediaKind, size = 20): React.ReactNode {
  if (k === 'audio') return <IconMusic size={size} />;
  if (k === 'video') return <IconFilm size={size} />;
  return <IconFile size={size} />;
}

function snippetFor(e: MediaEntry): string | null {
  const path = e.rel.replace(/"/g, '\\"');
  if (e.kind === 'audio') return `<Audio src={staticFile("${path}")} />`;
  if (e.kind === 'image') return `<img src={staticFile("${path}")} style={{ width: 320 }} />`;
  if (e.kind === 'video') return `<video src={staticFile("${path}")} muted loop playsInline style={{ width: 640 }} />`;
  return null;
}

function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); } finally { ta.remove(); }
  return Promise.resolve();
}

export function AssetPanel({ projectDir, version, onChanged, onInsert, onToast }: Props) {
  const [entries, setEntries] = useState<MediaEntry[]>([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | MediaKind>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [selectedUrl, setSelectedUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    let live = true;
    setLoading(true);
    void (async () => {
      try {
        const list = await listMediaEntries(projectDir);
        if (!live) return;
        const sorted = [...list].sort((a, b) => {
          const aa = a.rel.startsWith('assets/') ? 0 : 1;
          const bb = b.rel.startsWith('assets/') ? 0 : 1;
          return aa !== bb ? aa - bb : a.rel.localeCompare(b.rel);
        });
        setEntries(sorted);
        setSelected((cur) => (cur && sorted.some((e) => e.rel === cur) ? cur : null));
      } catch {
        if (live) setEntries([]);
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, [projectDir, version]);

  /* 图片缩略图：blob URL 已在预览素材表里缓存，这里通常不会重复读盘 */
  useEffect(() => {
    let live = true;
    const images = entries.filter((e) => e.kind === 'image');
    void (async () => {
      const map: Record<string, string> = {};
      for (const e of images) {
        try { map[e.rel] = await mediaUrl(e.abs); } catch { /* 单个坏图不影响整面 */ }
      }
      if (live) setThumbs(map);
    })();
    return () => { live = false; };
  }, [entries]);

  useEffect(() => {
    let live = true;
    const e = entries.find((x) => x.rel === selected);
    if (!e || e.kind === 'font') { setSelectedUrl(''); return; }
    void (async () => {
      try {
        const u = await mediaUrl(e.abs);
        if (live) setSelectedUrl(u);
      } catch { if (live) setSelectedUrl(''); }
    })();
    return () => { live = false; };
  }, [selected, entries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) =>
      (filter === 'all' || e.kind === filter)
      && (!q || e.rel.toLowerCase().includes(q))
    );
  }, [entries, filter, query]);

  const pickImport = async (): Promise<void> => {
    try {
      const paths = await api.pickOpenFiles('导入素材到工程', EXT_FILTER);
      if (!paths.length) return;
      setBusy(true);
      const { ok, failed } = await importMediaFiles(projectDir, paths);
      if (ok > 0) {
        onToast(failed ? `已导入 ${ok} 个素材，${failed} 个失败` : `已导入 ${ok} 个素材到 assets/`);
        onChanged();
      } else {
        onToast('导入失败（文件被占用、没有权限，或不是支持的素材）');
      }
    } catch (e) {
      onToast('导入失败：' + String(e));
    } finally { setBusy(false); }
  };

  const selectedEntry = entries.find((e) => e.rel === selected) ?? null;

  const insert = (): void => {
    if (!selectedEntry) return;
    if (selectedEntry.kind === 'font') {
      const family = selectedEntry.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-');
      const fmt = selectedEntry.rel.split('.').pop()?.toLowerCase() ?? 'woff2';
      const code = `@font-face {\n  font-family: "${family}";\n  src: url("${selectedEntry.rel}") format("${fmt}");\n}`;
      void copyText(code).then(() => onToast('字体 @font-face 已复制，粘贴到样式文件即可')).catch(() => onToast('复制失败，请手动复制路径'));
      return;
    }
    const code = snippetFor(selectedEntry);
    if (!code) return;
    onInsert(code);
  };

  const copy = async (): Promise<void> => {
    if (!selectedEntry) return;
    try {
      await copyText(selectedEntry.rel);
      onToast('已复制相对路径');
    } catch { onToast('复制失败，请手动选择路径'); }
  };

  const reveal = async (): Promise<void> => {
    if (!selectedEntry) return;
    try {
      const last = selectedEntry.abs.replace(/[\\/][^\\/]+$/, '');
      await api.openPath(last);
    } catch { onToast('打开所在文件夹失败'); }
  };

  const remove = async (): Promise<void> => {
    if (!selectedEntry) return;
    const ok = await askConfirm({
      title: '删除素材',
      message: `确定删除 ${selectedEntry.rel}？代码里仍在引用的话，预览会立刻报错。\n文件会直接删除，不进回收站。`,
      danger: true,
      okText: '删除'
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.fsDelete(selectedEntry.abs);
      onToast('素材已删除');
      setSelected(null);
      onChanged();
    } catch (e) {
      onToast('删除失败：' + String(e));
    } finally { setBusy(false); }
  };

  return (
    <div className="asset-panel">
      <div className="asset-head">
        <div>
          <div className="section-title" style={{ marginBottom: 2 }}>素材库</div>
          <div className="asset-count">{entries.length} 个文件 · {entries.filter((e) => e.kind === 'image').length} 图 / {entries.filter((e) => e.kind === 'audio').length} 音</div>
        </div>
        <div className="asset-head-btns">
          <button className="icon-btn" title="重新扫描素材" onClick={() => onChanged()}><IconRefresh size={14} /></button>
          <button className="btn primary small" disabled={busy} onClick={() => void pickImport()}>
            <IconUpload size={13} /> 导入
          </button>
        </div>
      </div>

      <div className="asset-search">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索文件名或路径…" />
        {query && <button className="icon-btn" title="清空搜索" onClick={() => setQuery('')}><IconClose size={12} /></button>}
      </div>

      <div className="asset-filters">
        {FILTERS.map((f) => (
          <button key={f.id} className={`asset-filter ${filter === f.id ? 'active' : ''}`} onClick={() => setFilter(f.id)}>{f.label}</button>
        ))}
      </div>

      {loading && entries.length === 0 && <div className="asset-empty">正在扫描素材…</div>}
      {!loading && entries.length === 0 && (
        <div className="asset-empty">
          <IconPlus size={22} />
          <b>还没有素材</b>
          <span>点右上角「导入」，或把文件直接拖进窗口；素材会统一放进工程 assets/。</span>
        </div>
      )}
      {entries.length > 0 && filtered.length === 0 && <div className="asset-empty">没有匹配的素材</div>}

      {filtered.length > 0 && (
        <div className="asset-grid">
          {filtered.map((e) => (
            <div key={e.rel} className={`asset-card ${selected === e.rel ? 'active' : ''}`}
              onClick={() => setSelected(e.rel)} title={e.rel}>
              <div className="asset-thumb">
                {e.kind === 'image' && thumbs[e.rel]
                  ? <img src={thumbs[e.rel]} alt={e.name} loading="lazy" />
                  : <span className={`asset-kind-icon kind-${e.kind}`}>{kindIcon(e.kind, 22)}</span>}
                <span className={`asset-kind kind-${e.kind}`}>{kindLabel(e.kind)}</span>
              </div>
              <div className="asset-name">{e.name}</div>
              <div className="asset-size">{sizeText(e.size)}</div>
            </div>
          ))}
        </div>
      )}

      {selectedEntry && (
        <div className="asset-detail">
          <div className="asset-detail-head">
            <b title={selectedEntry.rel}>{selectedEntry.rel}</b>
            <span>{kindLabel(selectedEntry.kind)} · {sizeText(selectedEntry.size)}</span>
          </div>

          {selectedEntry.kind === 'image' && selectedUrl && (
            <div className="asset-preview"><img src={selectedUrl} alt={selectedEntry.name} /></div>
          )}
          {selectedEntry.kind === 'video' && selectedUrl && (
            <div className="asset-preview"><video src={selectedUrl} controls muted playsInline /></div>
          )}
          {selectedEntry.kind === 'audio' && selectedUrl && (
            <div className="asset-preview audio"><audio src={selectedUrl} controls /></div>
          )}

          <div className="asset-path mono" title={selectedEntry.rel}>{selectedEntry.rel}</div>
          <div className="asset-actions">
            <button className="btn primary small" onClick={insert}>
              {selectedEntry.kind === 'font' ? '复制用法' : '插入代码'}
            </button>
            <button className="btn small" onClick={() => void copy()}><IconFile size={12} /> 复制路径</button>
            <button className="btn small" onClick={() => void reveal()}><IconFolder size={12} /> 定位</button>
            <button className="btn small danger" disabled={busy} onClick={() => void remove()}><IconTrash size={12} /> 删除</button>
          </div>
        </div>
      )}
    </div>
  );
}
