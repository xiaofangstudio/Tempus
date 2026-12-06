import React, { useState } from 'react';
import { TUTORIALS } from '../core/tutorials';
import type { Lang } from '../core/templates';
import { IconClose } from './icons';

/* 教程面板：左侧章节目录，右侧正文。两份教程（TSX / Copper）内容完全不同，
 * 打开时默认落在当前工程用的语言上，也可以在这里切过去对照。 */
export function TutorialPanel({ lang, onClose }: { lang: Lang; onClose: () => void }) {
  const [cur, setCur] = useState<Lang>(lang);
  const [active, setActive] = useState<string>(TUTORIALS[lang].sections[0].id);
  const t = TUTORIALS[cur];
  const sec = t.sections.find((s) => s.id === active) ?? t.sections[0];

  const switchLang = (next: Lang): void => {
    setCur(next);
    setActive(TUTORIALS[next].sections[0].id);
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal tut" onClick={(e) => e.stopPropagation()}>
        <div className="tut-head">
          <div>
            <div className="tut-title">{t.title}</div>
            <div className="tut-sub">{t.subtitle}</div>
          </div>
          <div className="tut-head-right">
            <div className="tut-switch">
              <button type="button" className={`chip ${cur === 'tsx' ? 'active' : ''}`} onClick={() => switchLang('tsx')}>TSX / React</button>
              <button type="button" className={`chip ${cur === 'copper' ? 'active' : ''}`} onClick={() => switchLang('copper')}>Copper</button>
            </div>
            <span className="icon-btn" style={{ width: 26, height: 26 }} onClick={onClose}><IconClose size={12} /></span>
          </div>
        </div>
        <div className="tut-body">
          <nav className="tut-nav">
            {t.sections.map((s) => (
              <div key={s.id} className={`tut-nav-item ${s.id === sec.id ? 'active' : ''}`} onClick={() => setActive(s.id)}>
                {s.title}
              </div>
            ))}
          </nav>
          <div className="tut-doc">
            <h4>{sec.title}</h4>
            {sec.lines.map((l, i) => <p key={i}>{l}</p>)}
            {sec.code && (
              <pre className="tut-code">{sec.code.join('\n')}</pre>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
