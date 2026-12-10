import * as monaco from 'monaco-editor';

/* Copper 语言在 Monaco 里的最小支持：语法高亮 + 括号 + 注释切换。
 * Copper 的特点：缩进成块、括号调用、关键字全英文、变量名可以写中文。
 * 这里不做语义服务（补全靠工程模板自带的 lib/tempus.co 阅读）。 */

let registered = false;

const KEYWORDS = [
  'fn', 'function', 'if', 'elif', 'else', 'while', 'for', 'in', 'repeat', 'to',
  'return', 'break', 'continue', 'balo', 'class', 'new', 'import', 'and', 'or',
  'not', 'true', 'false', 'null', 'add', 'set', 'read', 'from'
];

const TYPES = ['int', 'str', 'bool', 'list', 'dict', 'float', 'var'];

const BUILTINS = [
  'print', 'join', 'len', 'round', 'floor', 'ceil', 'abs', 'sqrt', 'pow', 'mod',
  'min', 'max', 'rand', 'random', 'sin', 'cos', 'tan', 'log', 'exp',
  'upper', 'lower', 'trim', 'split', 'substr', 'strlen', 'contain', 'indexof',
  'char', 'writefile', 'readfile', 'getenv', 'pathjoin', 'listdir', 'makedir',
  'cwd', 'basename', 'dirname', 'extname', 'abspath', 'runcmd', 'sleep', 'platform',
  'dictallkey', 'dictin',
  /* Tempus 场景库：一句一层 */
  'scene', 'canvas', 'color', 'page', 'chapter',
  'title', 'subtitle', 'note', 'bullet', 'text',
  'rule', 'box', 'dot', 'ring', 'bar', 'poly', 'fill', 'img',
  'path', 'polyline', 'ellipse', 'arc', 'video',
  'group', 'group_end', 'typewriter', 'mask', 'blend', 'shadow', 'gradient_angle',
  'key', 'width', 'height', 'fontsize', 'progress',
  'stage', 'cube', 'ball', 'spin',
  'solid', 'plane', 'cylinder', 'cone', 'torus', 'ring3d', 'tetra', 'octa', 'dodeca',
  'mat', 'spin_axis', 'light', 'camera', 'particles',
  'drift', 'grow', 'turn', 'dim', 'blur', 'glow', 'edge',
  'theme', 'accent', 'second', 'ink', 'muted',
  'at', 'wait', 'hold', 'row', 'row_end', 'grid', 'grid_end', 'stagger',
  'card', 'kpi', 'quote', 'chip', 'steps', 'slide', 'cover',
  'grain', 'grid_bg', 'vignette', 'dotfield',
  'text_gradient', 'text_outline', 'pen', 'tint',
  'pulse', 'float', 'spin_forever', 'along',
  'number', 'table', 'code', 'footer', 'balance', 'space', 'light_theme', 'dark_theme',
  'transition', 'caption', 'karaoke', 'chart', 'line_chart', 'photo', 'photo_at',
  'volume', 'music', 'sound', 'beats',
  'export', 'exportTo',
  /* 库里给出的常用字符串常量（不是关键字，直接写字符串也一样） */
  'center', 'rise', 'fade', 'pop', 'left', 'right', 'top', 'bottom'
];

export function registerCopperLanguage(): void {
  if (registered) return;
  registered = true;

  monaco.languages.register({ id: 'copper', extensions: ['.co', '.cw'], aliases: ['Copper', 'copper'] });

  monaco.languages.setMonarchTokensProvider('copper', {
    keywords: KEYWORDS,
    typeKeywords: TYPES,
    builtins: BUILTINS,
    operators: ['+', '-', '*', '/', '==', '!=', '<=', '>=', '<', '>', '=', '+=', '-=', '*=', '/='],
    tokenizer: {
      root: [
        /* 注释：/** 是块注释（可跨行），/* 是行注释（写到行尾） */
        [/\/\*\*/, { token: 'comment', next: '@blockcomment' }],
        [/\/\*.*$/, 'comment'],
        [/"([^"\\]|\\.)*$/, 'string.invalid'],
        [/"/, { token: 'string.quote', bracket: '@open', next: '@string' }],
        [/\d+(\.\d+)?/, 'number'],
        [/[a-zA-Z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*/, {
          cases: {
            '@typeKeywords': 'type',
            '@keywords': 'keyword',
            '@builtins': 'predefined',
            '@default': 'identifier'
          }
        }],
        [/[{}()\[\]]/, '@brackets'],
        [/[<>=!+\-*/]+/, 'operator']
      ],
      blockcomment: [
        [/[^*]+/, 'comment'],
        [/\*\//, { token: 'comment', next: '@pop' }],
        [/\*/, 'comment']
      ],
      string: [
        [/[^\\"]+/, 'string'],
        [/\\./, 'string.escape'],
        [/"/, { token: 'string.quote', bracket: '@close', next: '@pop' }]
      ]
    }
  });

  monaco.languages.setLanguageConfiguration('copper', {
    comments: { lineComment: '/*' },
    brackets: [['{', '}'], ['(', ')'], ['[', ']']],
    autoClosingPairs: [
      { open: '{', close: '}' },
      { open: '(', close: ')' },
      { open: '[', close: ']' },
      { open: '"', close: '"' }
    ],
    surroundingPairs: [
      { open: '{', close: '}' },
      { open: '(', close: ')' },
      { open: '[', close: ']' },
      { open: '"', close: '"' }
    ],
    indentationRules: {
      increaseIndentPattern: /^\s*(if|elif|else|while|for|repeat|fn|function|class)\b.*$/,
      decreaseIndentPattern: /^\s*$/
    }
  });
}
