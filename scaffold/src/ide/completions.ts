import * as monaco from 'monaco-editor';

/* Tempus 自动补全：在 Monaco 自带的 TypeScript 语言服务之上，
 * 再补一层「这个应用特有的写法」——新场景、时间轴、音频、注册合成。
 *
 * 语言服务负责类型、成员、跨文件自动导入；这里负责把常见骨架一次补全，
 * 让用户打 `useFrame`、`seq`、`audio` 就能直接得到能跑的代码。 */

let registered = false;

type Snip = {
  label: string;
  detail: string;
  insert: string;
  doc?: string;
  sort?: string;
};

const TEMPUS_SNIPPETS: Snip[] = [
  {
    label: 'scene',
    detail: 'Tempus 场景组件骨架',
    sort: '0001',
    insert: [
      "import React from 'react';",
      "import { AbsoluteFill, useFrame, useVideoConfig } from 'tempus';",
      '',
      'export default function Scene() {',
      '  const frame = useFrame();',
      '  const { width, height, fps, durationInFrames } = useVideoConfig();',
      '',
      '  return (',
      '    <AbsoluteFill style={{ background: \'#081427\' }}>',
      '      {/* 内容 */}',
      '    </AbsoluteFill>',
      '  );',
      '}'
    ].join('\n'),
    doc: '新场景最常用的起点：帧号、画幅、时长都已备好。'
  },
  {
    label: 'useFrame',
    detail: '当前帧（number）',
    sort: '0100',
    insert: 'const frame = useFrame();'
  },
  {
    label: 'useVideoConfig',
    detail: '画幅 / 帧率 / 总帧数',
    sort: '0101',
    insert: 'const { width, height, fps, durationInFrames } = useVideoConfig();'
  },
  {
    label: 'interpolate',
    detail: '按帧区间插值',
    sort: '0102',
    insert: [
      'const value = interpolate(',
      '  frame,',
      '  [${1:0}, ${2:60}],',
      '  [${3:0}, ${4:1}],',
      '  { extrapolateLeft: \'clamp\', extrapolateRight: \'clamp\' }',
      ');'
    ].join('\n')
  },
  {
    label: 'spring',
    detail: '弹簧缓动值',
    sort: '0103',
    insert: [
      'const t = spring({ frame, fps, config: { damping: ${1:200}, stiffness: ${2:100} } });'
    ].join('\n')
  },
  {
    label: 'sequence',
    detail: '局部时间轴片段',
    sort: '0104',
    insert: [
      '<Sequence from={${1:0}} durationInFrames={${2:60}}>',
      '  {/* ${3:子场景} */}',
      '</Sequence>'
    ].join('\n')
  },
  {
    label: 'absoluteFill',
    detail: '铺满画幅的容器',
    sort: '0105',
    insert: '<AbsoluteFill style={{ ${1:background: \'#000\'} }}>{/* ${2:内容} */}</AbsoluteFill>'
  },
  {
    label: 'audio',
    detail: '挂载音频素材',
    sort: '0106',
    insert: '<Audio src={staticFile(\'${1:assets/bgm.mp3}\')} ${2:volume={0.6}} />'
  },
  {
    label: 'registerComposition',
    detail: '注册合成（导出入口）',
    sort: '0107',
    insert: [
      "import { registerComposition } from 'tempus';",
      'registerComposition({ id: \'${1:${TM_FILENAME_BASE}}\', width: ${2:1920}, height: ${3:1080}, fps: ${4:30}, durationInFrames: ${5:120} });'
    ].join('\n')
  },
  {
    label: 'mark',
    detail: '时间轴标记',
    sort: '0108',
    insert: 'mark(${1:60}, \'${2:副歌开始}\');'
  },
  {
    label: 'staticFile',
    detail: '工程素材 URL',
    sort: '0109',
    insert: 'staticFile(\'${1:assets/photo.png}\')'
  },
  {
    label: 'raf',
    detail: '按帧计算动画进度',
    sort: '0110',
    insert: [
      'const progress = Math.min(1, frame / Math.max(1, durationInFrames - 1));',
      'const x = interpolate(progress, [0, 1], [${1:0}, ${2:100}]);'
    ].join('\n')
  }
];

const REACT_SNIPPETS: Snip[] = [
  {
    label: 'rfc',
    detail: 'React 函数组件',
    sort: '0200',
    insert: [
      'export default function ${1:Component}() {',
      '  return ${2:null};',
      '}'
    ].join('\n')
  },
  {
    label: 'useMemo',
    detail: 'useMemo 缓存值',
    sort: '0201',
    insert: 'const ${1:value} = React.useMemo(() => ${2:计算}, [${3:frame}]);'
  },
  {
    label: 'useEffect',
    detail: 'useEffect 副作用',
    sort: '0202',
    insert: 'React.useEffect(() => {\n  ${1:副作用}\n}, [${2:frame}]);'
  }
];

function toItems(
  kind: monaco.languages.CompletionItemKind,
  list: Snip[],
  range: monaco.IRange
): monaco.languages.CompletionItem[] {
  return list.map((it) => ({
    label: it.label,
    detail: it.detail,
    documentation: it.doc ? { value: it.doc } : undefined,
    kind,
    sortText: it.sort,
    range,
    insertText: it.insert,
    insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
  }));
}

export function registerTempusCompletions(): void {
  if (registered) return;
  registered = true;

  const provider: monaco.languages.CompletionItemProvider = {
    triggerCharacters: ['<', ':', '"', "'"],
    provideCompletionItems: (model, pos, ctx) => {
      /* 撤销 / 多光标 / 刚删除行时，Monaco 可能给出已经越界的行号；
       * 这里必须兜住，否则补全弹窗会把整条编辑链抛出 "Illegal value for lineNumber"。 */
      try {
        const lineNumber = Math.min(Math.max(1, pos.lineNumber), model.getLineCount());
        const line = model.getLineContent(lineNumber);
        const col = Math.min(Math.max(1, pos.column), line.length + 1);
        const before = line.slice(0, col - 1);
        /* 注释里不弹：注释写中文时弹一堆代码片段很吵 */
        if (/^\s*(\/\/|\*)/.test(before)) return { suggestions: [] };
        const word = model.getWordUntilPosition({ lineNumber, column: col } as monaco.Position).word;
        // 只在词首附近给片段，避免每敲一个字符都刷全表（语言服务本身还在补）
        if (word.length > 14) return { suggestions: [] };
        const startCol = Math.max(1, Math.min(col - word.length, line.length + 1));
        const range = {
          startLineNumber: lineNumber, endLineNumber: lineNumber,
          startColumn: startCol, endColumn: Math.max(startCol, Math.min(col, line.length + 1))
        } as monaco.IRange;
        return {
          suggestions: [
            ...toItems(monaco.languages.CompletionItemKind.Snippet, TEMPUS_SNIPPETS, range),
            ...toItems(monaco.languages.CompletionItemKind.Snippet, REACT_SNIPPETS, range)
          ]
        };
      } catch {
        return { suggestions: [] };
      }
    }
  };

  for (const lang of ['typescript', 'javascript']) {
    monaco.languages.registerCompletionItemProvider(lang, provider);
  }
}
