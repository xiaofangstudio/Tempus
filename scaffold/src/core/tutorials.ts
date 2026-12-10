/* 两份教程：TSX 与 Copper。文案跟着真实 API 走，改接口时同步这里。
 * 代码块用 lines: string[] 而不是模板字符串，避免转义地狱。 */

export type TutorialSection = {
  id: string;
  title: string;
  lines: string[];        // 正文段落
  code?: string[];        // 代码块（可选）
};

export type Tutorial = {
  title: string;
  subtitle: string;
  sections: TutorialSection[];
};

const TSX: Tutorial = {
  title: '用 TSX 写动画',
  subtitle: '组件 + 逐帧函数。能力最全，能跑任意 JS、three.js 和 npm 包。',
  sections: [
    {
      id: 'shape',
      title: '1. 一个工程长什么样',
      lines: [
        '每个工程有一个 project.json，里面写着入口文件（entry）、画幅和帧率。Tempus 只负责把入口编译成一个 HTML 文档，塞进预览窗口。',
        '标准工程把三幕拆成三个文件：src/index.tsx 负责编排，src/scenes/ 下是每一幕，src/data.ts 放文案，src/theme.ts 放颜色和缩放系数。',
        '改完保存（Ctrl+S）就会自动重编译，预览立刻变。'
      ],
      code: [
        '{',
        '  "name": "我的动效",',
        '  "entry": "src/index.tsx",',
        '  "fps": 30, "width": 1920, "height": 1080',
        '}'
      ]
    },
    {
      id: 'comp',
      title: '2. 注册一个合成',
      lines: [
        '合成（composition）是渲染的最小单位：宽、高、帧率、总帧数，加一个组件。',
        '时间轴上的每一格，都是这个组件在某一帧的渲染结果。'
      ],
      code: [
        "import React from 'react';",
        "import { registerComposition } from 'tempus';",
        '',
        'function Main() {',
        '  return <div style={{ color: \'#fff\' }}>第一帧</div>;',
        '}',
        '',
        'registerComposition({',
        "  id: 'main', width: 1920, height: 1080, fps: 30,",
        '  durationInFrames: 150,',
        '  component: Main',
        '});'
      ]
    },
    {
      id: 'frame',
      title: '3. 帧就是时间',
      lines: [
        '组件里用 useFrame() 拿当前帧，用 useVideoConfig() 拿总帧数和帧率。不要用 Date.now() 或 Math.random()——同一帧渲染两次必须一模一样，导出才对得上。',
        '要随机就用 tempus 提供的 random(seed)，它是确定性的。'
      ],
      code: [
        "import { useFrame, useVideoConfig } from 'tempus';",
        '',
        'function Main() {',
        '  const frame = useFrame();',
        '  const { durationInFrames, fps } = useVideoConfig();',
        '  const seconds = frame / fps;   // 帧换算成秒',
        '  // ...',
        '}'
      ]
    },
    {
      id: 'anim',
      title: '4. 让东西动起来',
      lines: [
        'interpolate 把帧区间映射成数值区间，配 Easing 就是一条缓动曲线。这是最常用的一招。',
        '想要弹簧感用 spring()，想要噪声（做抖动、呼吸）用 noise1D()。'
      ],
      code: [
        "const up = interpolate(frame, [0, 24], [40, 0], { easing: Easing.outCubic });",
        "const op = interpolate(frame, [0, 18], [0, 1]);",
        '',
        '<div style={{ transform: `translateY(${up}px)`, opacity: op }}>标题</div>'
      ]
    },
    {
      id: 'seq',
      title: '5. 串场：Sequence / Series / Freeze',
      lines: [
        'Sequence 让子组件在指定帧区间内播放，from 是起点、durationInFrames 是长度。子组件里的 frame 会从 0 重新算。',
        'Series 按顺序自动排下一段，不用手算偏移。Freeze 把某一帧定格。',
        '多幕片子基本就是几个 Sequence 并排。'
      ],
      code: [
        '<AbsoluteFill>',
        '  <Sequence from={0}   durationInFrames={90}><Intro /></Sequence>',
        '  <Sequence from={90}  durationInFrames={150}><Feature /></Sequence>',
        '  <Sequence from={240} durationInFrames={90}><Outro /></Sequence>',
        '</AbsoluteFill>'
      ]
    },
    {
      id: 'meta',
      title: '6. 章节、素材与声音',
      lines: [
        'mark(帧, 名字) 在时间轴上打一个章节标记——你看到的分段就是这么来的。',
        'staticFile("assets/bg.png") 把工程里的素材变成可用的 URL；注意 assets 要放工程目录里。',
        'Audio 组件按帧播放音频，导出时会自动混进 MP4。'
      ],
      code: [
        "mark(0, '第一幕 · 标题');",
        "mark(90, '第二幕 · 特性');",
        '',
        "<img src={staticFile('assets/logo.png')} />",
        "<Audio src={staticFile('assets/bgm.mp3')} />"
      ]
    },
    {
      id: 'tips',
      title: '7. 几条纪律',
      lines: [
        '每一帧都是 frame 的纯函数：同样的 frame，永远同样的画面。',
        '不写跨帧可变状态（模块级 let 累加之类），否则预览和导出会对不上。',
        '3D 工程里场景只构建一次，每帧只更新相机与物体参数，然后 renderer.render。',
        '尺寸尽量乘一个缩放系数 S（标准模板里是 width / 1920），换画幅时整片自动等比。'
      ]
    }
  ]
};

const COPPER: Tutorial = {
  title: '用 Copper 写动画',
  subtitle: 'Copper 本来的语法：括号调用、str/list/fn/for；Tempus 只多一批函数，不添语法。23 节从最小脚本一直到整片。',
  sections: [
    {
      id: 'inside',
      title: '1. Copper 现在住在 Tempus 里',
      lines: [
        '以前 Tempus 要靠外部的 copper-run.exe 跑脚本；现在 Copper 的语言内核直接编进 Tempus，没有子进程、没有运行时文件要另装。',
        '保存工程时，Tempus 会在自己的进程里跑一遍你的脚本：所有 for、函数、计算都在这一刻算完，最后一句 export() 把结果写成场景 JSON。',
        '所以写起来轻：不用关心帧、不用写组件、不用管状态。'
      ],
      code: [
        '你的脚本  →  （Tempus 内置内核一次跑完）  →  场景 JSON  →  渲染'
      ]
    },
    {
      id: 'min',
      title: '2. 最小脚本',
      lines: [
        '工程根目录有 main.co（入口）和 lib/tempus.co（场景库），project.json 的 entry 指向 main.co。',
        '开头固定两行：import json、import "lib/tempus.co"。标准库的 import 必须写在主脚本里。',
        '最后一句 export()，把这一份场景交给 Tempus。'
      ],
      code: [
        'import json',
        'import "lib/tempus.co"',
        '',
        'scene(5)',
        'color("#101318")',
        '',
        'page("center")',
        'title("新的工程")',
        'subtitle("一个场景、几行代码")',
        '',
        'export()'
      ]
    },
    {
      id: 'words',
      title: '3. 只加了函数，写法一个字没改',
      lines: [
        'Copper 里没有"动画语法"这种东西。Tempus 做的就是写一个 lib/tempus.co，里面全是普通 fn：title、bullet、ring、cube……',
        '所以你写片子还是在写一段 Copper 程序：str 声明、list 装数据、fn 封装一幕、for 批量出层，最后 export()。关键字是 fn/str/list/for/if/return 这些，一个都没动。',
        '中文可以写，但只出现在字符串和注释里（名字也允许用中文）——语言支持中文，没有中文语法。',
        '注释照旧：/* 写到行尾，/** 可以跨行。'
      ],
      code: [
        'fn scene_at(name, sec)        /* 自己封装的函数 */',
        '    page("center", sec)',
        '    chapter(name, sec)',
        '',
        'scene_at("开场", 0)          /* 调用就是普通调用 */',
        'title("Tempus")'
      ]
    },
    {
      id: 'layout',
      title: '4. 排版游标：不写坐标怎么排',
      lines: [
        '页里有一条看不见的游标。title、subtitle、bullet 每加一个元素，游标就往下走一格，所以从上往下写就是在往下排。',
        'page("center") 换一页并把游标放回中间；page("top") 从上方开始排，page("bottom") 从下方开始排。',
        'page("center", 2.6) 还能顺便把这一页的时间起点设成第 2.6 秒——写正片就是这么分幕的。',
        '真要精确到位，再用 text 那一档：text("随便放", 640, 200, 40) 就是 内容、x、y、字号。'
      ],
      code: [
        'page("center")',
        'title("开场")',
        'subtitle("自动排在标题下面")',
        'note("再下面一行小字")',
        '',
        'page("center", 2.6)',
        'bullet("换一页，时间从 2.6 秒算起")',
        'bullet("每一条自动往下走")'
      ]
    },
    {
      id: 'motion',
      title: '5. 入场动画：第二个参数',
      lines: [
        '入场方式写在元素后面当参数，字符串："rise" 从下往上推、"fade" 原地淡入、"pop" 从小弹到正常、"left"/"right" 从侧面进来。',
        '还有两个静态效果同样作用在刚写的那一层：glow(30, "#4f7cff") 给一层光，edge(2, "#a855f7") 描一圈边。',
        '不写就用默认的 "rise"。参数写错了不会报错，只是当普通字符串处理；没定义的函数名才报「变量没有定义」。'
      ],
      code: [
        'title("Tempus", "rise")',
        'subtitle("原地淡入", "fade")',
        'dot(16, "#4f7cff", "pop")'
      ]
    },
    {
      id: 'tween',
      title: '6. 补间：让这一层在几秒里动起来',
      lines: [
        '入场只管那一瞬。要让层在片子里持续运动，就在它后面接着调用：drift 平移、grow 缩放、turn 旋转、dim 变淡、blur 虚化。',
        '每个都是普通函数：目标值 + 用几秒，后面的参数可以省。它作用在刚写的那一层上。',
        '时间从写这一行的时刻算起，值和帧号一一对应——拖时间轴看到的，就是导出后每一帧的样子。',
        '第一个参数是横、第二个是纵：drift(0, -80, 1) 是横向不动、往上 80 像素、用 1 秒。'
      ],
      code: [
        'title("Tempus")',
        'drift(0, -80, 1)        /* 往上飘 80，用 1 秒 */',
        'dim(0.55, 1.2)          /* 淡到 55% */',
        '',
        'box(420, 220)',
        'grow(1.08, 0.8)         /* 放大到 1.08 */',
        'turn(-6, 1)             /* 逆时针转 6 度 */'
      ]
    },
    {
      id: 'shapes',
      title: '7. 2D：线、块、圆、环、进度条、多边形、渐变',
      lines: [
        'rule(0.4) 一条横线，参数是宽度占画布的比例。',
        'box(420, 220) 一个色块（宽、高、颜色、圆角都可选）；dot(60) 一个圆点，参数是直径。',
        'ring(120, 8, 0.72) 圆环进度：直径、线宽、进度。bar(0.5, 0.6) 进度条：宽占比、进度。',
        'poly("0,-80 70,40 -70,40") 多边形，点串的坐标相对自己的中心；fill("#4f7cff", "#a855f7") 渐变块；img("assets/a.png", 320) 放图片。',
        '这些都不需要坐标，跟着游标往下排。'
      ],
      code: [
        'ring(120, 8, 0.72)',
        'bar(0.5, 0.6)',
        'poly("0,-80 70,40 -70,40", "#a855f7")',
        'fill("#4f7cff", "#a855f7")',
        'img("assets/logo.png", 320)'
      ]
    },
    {
      id: 'three',
      title: '8. 3D：stage / cube / ball / spin',
      lines: [
        'stage() 开一场 3D，后面的 cube、ball 都进这一场；cube 边长、颜色、横向偏移，ball 是半径。',
        'spin(0.6) 设自转速度。旋转角只由帧号决定，所以拖时间轴和导出逐帧完全一致，不会预览和成片不一样。',
        '3D 那一层铺满画面，通常放在最后、单独一幕。'
      ],
      code: [
        'stage()',
        'cube(220, "#4f7cff")',
        'ball(120, "#a855f7", 340)',
        'spin(0.6)'
      ]
    },
    {
      id: 'sound',
      title: '9. 声音：播放头走到哪，音乐就在哪',
      lines: [
        'music 铺一段配乐，默认铺到片尾；sound 是一声音效，从指定秒数起播它自己的长度。路径相对工程，素材放 assets/。',
        '音量 0~1，不写就用 volume 设的主音量。',
        '不需要写任何代码也行：把配乐命名成 assets/bgm.mp3 或 assets/music.mp3，播放时它自己就跟着走——音频监视里那个小三角只是单独听一下这个文件。',
        '预览是一路真发声；导出时父进程按同一份时间线离线混音，成片和预览听到的一样。'
      ],
      code: [
        'music("assets/bgm.mp3", 0.7)      /* 配乐，音量 70% */',
        'sound("assets/whoosh.wav", 2.4)   /* 第 2.4 秒来一下 */',
        'volume(0.9)                       /* 之后写的都按 90% */'
      ]
    },
    {
      id: 'loop',
      title: '10. 循环和计算——这才是它舒服的地方',
      lines: [
        '因为脚本在编译期就跑完了，for 可以直接用来批量出层、算时间、拼文字，不用管运行时开销。',
        '名字用英文就行，中文放进字符串里。class、try、dict、高阶函数这些也都在，和语言文档里写的一样。'
      ],
      code: [
        'list feats = ["确定性", "实时预览", "可编程", "能导出"]',
        'int i = 0',
        'for f in feats',
        '    bullet(f)',
        '    i += 1',
        '',
        'note(join("一共 ", i, " 条"))'
      ]
    },
    {
      id: 'more',
      title: '11. 更多图元：路径、椭圆、扇形、折线',
      lines: [
        'path 吃 SVG 指令，坐标以这一层中心为原点；w/h 是 viewBox 大小，stroke 大于 0 就描边，fill 写 false 只描边，dash 给虚线。',
        'ellipse(宽, 高) 是任意比例的椭圆；arc(半径, 起始角, 结束角) 直接生成扇形，角度顺时针、0 度朝右。',
        'polyline 是折线（不闭合），点串写法跟 poly 一样；video 是视频层，currentTime 跟着帧走。',
        '曲线、圆角矩形、任意形状都从 path 走：贝塞尔、二次曲线、弧线，SVG 怎么写它就怎么画。'
      ],
      code: [
        'path("M-90,-56 L90,-56 L0,68 Z", 240, 200, "#4f7cff")',
        'ellipse(240, 110, "#0ea5e9")',
        'arc(100, 200, 340, "#a855f7", 8, false)',
        'polyline("-200,60 -120,0 -40,60 40,0 120,60", "#f59e0b", 5, "pop", "12 8")'
      ]
    },
    {
      id: 'effects',
      title: '12. 效果：组、蒙版、混合、阴影、打字机',
      lines: [
        'group(x, y) 到 group_end() 之间的层装成一组，子层坐标相对组中心，组可以整体位移缩放。',
        'typewriter(每秒字数) 让刚写的文字逐字出现；mask("circle(45%)") 裁剪，参数就是 CSS clip-path。',
        'blend("screen") 混合模式，shadow(0, 14, 26) 是带偏移的阴影，gradient_angle(deg) 改渐变方向。',
        '这些和 glow、edge 一样，都是作用在刚写的那一层上的普通函数。'
      ],
      code: [
        'group(0, 40, 0, 0)',
        'dot(30, "#22d3ee", "pop", -170)',
        'dot(30, "#4f7cff", "pop", 0, -50)',
        'dot(30, "#a855f7", "pop", 170, -100)',
        'group_end()',
        'drift(0, -24, 2)',
        '',
        'subtitle("逐字出现")',
        'typewriter(18)'
      ]
    },
    {
      id: 'three2',
      title: '13. 3D 进阶：几何、材质、灯光、相机、粒子',
      lines: [
        'solid(形状, 尺寸, 颜色, x, y, z) 是通用实体：cube、ball、plane、cylinder、cone、torus、ring、tetra、octa、dodeca。',
        'mat(粗糙度, 金属度, 自发光, 线框, 透明度) 改刚加的实体；spin_axis(横, 纵) 改自转轴向。',
        'light("dir" | "point" | "ambient", 颜色, 强度, x, y, z) 可以写多盏；camera(距离, 绕 Y 角, 俯角, 视线高度, 视场角) 管机位。',
        'particles(数量, 散布半径, 点大小, 颜色, 自转) 铺一层星空。旋转角全部由帧号决定，预览和导出一致。'
      ],
      code: [
        'stage(0.35)',
        'torus(230, "#4f7cff", -420)',
        'cylinder(180, "#a855f7", 420)',
        'mat(0.35, 0.5, "#101a2e", false, 1)',
        'light("dir", "#ffffff", 2.2, 300, 500, 700)',
        'light("point", "#7aa2ff", 1.2, -300, 300, 500)',
        'camera(1000, 18, 12, 0, 50)',
        'particles(700, 760, 4, "#8ab4ff", 0.25)'
      ]
    },
    {
      id: 'keys',
      title: '14. 关键帧：任意属性、任意多段',
      lines: [
        'key(属性, 起点, 终点, 用几秒, 缓动, 循环) 是通用补间，属性可以写 w、h、size、spacing、radius、progress、stroke、chars，当然还有 dx、dy、scale、rotate、opacity、blur。',
        '同一个属性连着写多条，就是关键帧序列：前一段的终点当后一段的起点，按时间自动接上。',
        '最后一个参数写 true 就循环来回跑；缓动名和之前一样，outCubic、inOutCubic、inOutBack 这些都在。',
        'width / height / fontsize / progress 是常用的几个简写。'
      ],
      code: [
        'bar(0.5, 0)',
        'progress(1, 0, 2)                 /* 两秒走满 */',
        '',
        'box(300, 160)',
        'width(520, 1)                     /* 一秒长到 520 */',
        'key("radius", 0, 60, 1.2, "inOutBack")',
        'key("opacity", 1, 0.4, 0.8, "inOutQuad", true)'
      ]
    },
    {
      id: 'comfy',
      title: '15. 写起来舒服：主题、横排、组件',
      lines: [
        'theme(主色, 副色) 定一次，之后 accent() second() ink() muted() 直接用，不用背色号。',
        'row(间距) 到 row_end() 之间的层自动左右均分、对齐同一条中线；grid(列数) 到 grid_end() 自动换行。',
        'card(标题, 正文) 一块卡片、kpi(数字, 说明) 一个指标、quote(句子, 作者) 一段引言、chip(文字) 一个小标签——都自己排，不用给坐标。',
        'slide(标题, 要点 list) 直接出一页；stagger(帧) 让这一页的层依次进场，不用挨个写时间。'
      ],
      code: [
        'theme("#4f7cff", "#a855f7")',
        'cover("写起来更舒服", "主题、排版、组件", "小方工作室")',
        '',
        'slide("三件事", ["主题色直接用", "横排不用算", "组件不写坐标"], 2.4, "center")',
        'stagger(3)',
        '',
        'page("center", 5)',
        'row(50)',
        'kpi("1.9", "版本")',
        'kpi("15", "教程")',
        'row_end()',
        '',
        'card("卡片", "底色、标题、正文一次写好。", 760, 300)'
      ]
    },
    {
      id: 'texture',
      title: '16. 背景与文字效果',
      lines: [
        'grain(强度) 铺胶片颗粒，grid_bg(步长) 铺网格，vignette(强度) 压暗四角，dotfield(步长) 铺点阵——这些都垫在最底层，不会盖住内容。',
        'text_gradient(角度, 起色, 止色) 让标题变成渐变字，text_outline(px) 描一圈边，pen(占比) 是马克笔高亮。',
        'pulse() 呼吸、float() 上下浮、spin_forever() 一直转，都是循环的；along(SVG 路径, 秒) 让一层顺着路径走。',
        'tint("grayscale(1)") 直接套任意 CSS 滤镜，作用在刚写的那一层上。'
      ],
      code: [
        'grain(0.05)',
        'grid_bg(96)',
        'vignette(0.5)',
        '',
        'page("center")',
        'title("渐变字", "pop", 150)',
        'text_gradient(90, "#4f7cff", "#a855f7")',
        '',
        'note("下面这颗点在呼吸")',
        'dot(40, "#22d3ee")',
        'pulse(1.2, 0.35)'
      ]
    },
    {
      id: 'data',
      title: '17. 数字、表格、代码块、页脚',
      lines: [
        'number(目标值, 说明) 数字从 0 滚上去，千分位自动加；第四个数是小数位，第五个是字号。',
        'table(表头, 若干行) 列宽均分、表头有色、隔行浅底；每行就是一个 list。',
        'code(若干行, 宽度, 字号, 标题) 深底圆角代码块，等宽字体；行用 list 传，一行一项。',
        'footer("左边小字") 落在页脚，右下角页码自动加一，不占正文游标。',
        'light_theme() 整片换成白底深字，卡片、表格、网格一起换；要回去就 dark_theme()。',
        'balance() 把这一页的内容整体垂直居中，内容多高都不用自己数。'
      ],
      code: [
        'page("top", 2)',
        'title("数字与表格", "rise", 86)',
        'number(128000, "累计运行次数", 1.2, 0, 92)',
        'table(["能力", "写法"], [["数字滚动", "number()"], ["表格", "table()"]], 1000, 76, 32)',
        'footer("小方工作室")',
        '',
        'code(["fn main()", "    print(1)"], 1040, 34, "main.co")'
      ]
    },
    {
      id: 'whole',
      title: '18. 整片级：转场、字幕、图表、图片',
      lines: [
        'transition("push") 写在 page 之前，决定上一页整页怎么走：fade / push / back / up / zoom / wipe / cut，第二个参数是秒数。',
        'caption("一句字幕") 贴底部安全区，写完自动把时间让给下一句；karaoke("这一句", 3) 是三秒内一个字一个字亮起来，亮色默认主题色。',
        'chart([12, 26, 40, 58]) 柱状图按最大值自动归一、逐根长出来；line_chart([...]) 是同组数据连成折线。',
        'photo("assets/a.png", 700, 400) 图片自己缓慢推近（Ken Burns），圆角裁剪不溢出；photo_at("assets/a.png", 300, 200, 420, 260) 是画中画，任意位置。',
        '这些全都还是普通函数：能放进 for 批量生成，也能被自己的 fn 包起来。'
      ],
      code: [
        'transition("push", 0.45)          /* 上一页整页向左推走 */',
        'page("top", 3)',
        'title("图表与字幕", "rise", 82)',
        'chart([12, 26, 40, 58, 72, 95], 900, 300)',
        'line_chart([3, 9, 6, 14, 11, 20], 760, 240)',
        '',
        'photo("assets/demo.png", 700, 400)',
        'caption("图片在缓慢推近")',
        'karaoke("这一句会一个字一个字亮起来", 3)'
      ]
    },
    {
      id: 'twod',
      title: '19. 2D 能写什么：一张清单',
      lines: [
        '排版：page title subtitle note bullet rule space balance footer chapter at wait hold beats——一页多高的内容都能排开，不用手算坐标。',
        '图元：box dot ring bar poly fill path polyline ellipse arc img video group——矢量、位图、视频、任意 SVG 路径都能进画面。',
        '整块组件：cover slide card kpi quote chip steps table code number chart line_chart photo。',
        '效果：glow edge shadow mask blend blur gradient_angle text_gradient text_outline pen tint pulse float spin_forever along。',
        '背景：color theme grain grid_bg vignette dotfield dark_theme light_theme。',
        '补间：key drift grow turn dim blur width height fontsize progress——任意属性、任意多段、可 loop。',
        '关键：这些不是"支持的语法子集"，全是 fn。所以能 for 循环批量出层、能 if 分支换皮、能自己再包一层。'
      ],
      code: [
        'page("top")',
        'title("一张清单", "rise", 84)',
        'row(32)',
        'card("排版", "不用手算坐标", 380, 240)',
        'card("图元", "矢量与位图都能进", 380, 240)',
        'card("组件", "卡片、表格、代码块", 380, 240)',
        'row_end()',
        'ring(120, 8, 0.72)',
        'progress(0.6)',
        'along("M0,0 A200,200 0 0,1 400,0")',
        'mask("inset(0 round 20px)")',
        'text_gradient(120, "#4f7cff", "#a855f7")',
        'pulse(1.2, 0.4)'
      ]
    },
    {
      id: 'threed',
      title: '20. 3D 能写什么：一张清单',
      lines: [
        '舞台：stage() 开一个 three 层，它永远垫在 2D 下面；出来的东西和 2D 同画面叠加。',
        '几何：cube ball solid("box|sphere|plane|cylinder|cone|torus|ring|tetra|octa|dodeca", 尺寸, 颜色, x, y, z)。',
        '材质：mat(粗糙度, 金属度, 自发光色, 线框, 透明)——同一个几何换个材质就是完全另一种质感。',
        '灯光：light("ambient|dir|point", 颜色, 强度, x, y, z)；相机 camera(距离, 环绕角, 俯仰角, 注视高度, 视角)。',
        '粒子：particles(数量, 扩散, 尺寸, 颜色, 旋转速度)，位置由确定性哈希算，拖到任何一帧都一模一样。',
        '旋转：spin(速率) 全局自转，spin_axis(x, y) 换轴；at_z 决定前后遮挡，所以能摆出真的纵深。'
      ],
      code: [
        'stage(0)',
        'cube(200, "#4f7cff", -260, 0, 0)',
        'ball(120, "#a855f7", 260, 0, 0)',
        'solid("torus", 180, "#22d3ee", 0, -140, -120)',
        'mat(0.3, 0.6, "#000000", false, 1)',
        'spin(0.4)',
        'spin_axis(1, 0.6)',
        'light("dir", "#ffffff", 1.5, 320, 460, 700)',
        'light("point", "#4f7cff", 1.2, -300, -200, 500)',
        'camera(900, 18, 10, 0, 45)',
        'particles(700, 620, 4, "#8ab4ff", 0.2)'
      ]
    },
    {
      id: 'film',
      title: '21. 从零到成片：一条能跑的短片',
      lines: [
        '下面这份是完整脚本，六幕、20 秒：封面 → 要点 → 数据 → 字幕 → 3D → 片尾，中间用四种转场接起来。',
        '每一幕只做三件事：page 起头、chapter 打点、往里放内容；转场写在 page 前面。',
        '抄下来把文字换掉，就是你的片子。'
      ],
      code: [
        'import json',
        'import "lib/tempus.co"',
        '',
        'scene(20)',
        'color("#0b0e14")',
        'theme("#4f7cff", "#a855f7")',
        'grain(0.05)',
        'vignette(0.5)',
        '',
        'transition("fade", 0.4)',
        'page("center", 0)',
        'chapter("封面")',
        'cover("写起来更舒服", "转场、字幕、图表、图片，全是函数", "小方工作室")',
        '',
        'transition("push", 0.45)',
        'page("top", 3)',
        'chapter("要点")',
        'list pts = ["整片转场 transition", "字幕 caption / karaoke", "图表 chart"]',
        'slide("这一版补了什么", pts)',
        'footer("小方工作室")',
        '',
        'transition("wipe", 0.5)',
        'page("top", 8)',
        'chapter("数据")',
        'title("数字与图表", "rise", 82)',
        'number(126595, "一个月写的层数", 1.4, 0, 96)',
        'chart([12, 26, 40, 58, 72, 95], 900, 300)',
        'line_chart([3, 9, 6, 14, 11, 20], 760, 240)',
        'footer("小方工作室")',
        '',
        'transition("fade", 0.4)',
        'page("center", 12.5)',
        'chapter("字幕")',
        'photo("assets/demo.png", 760, 420)',
        'caption("图片在缓慢推近，字幕在底下走")',
        'karaoke("这一句会一个字一个字亮起来", 3)',
        'footer("小方工作室")',
        '',
        'transition("zoom", 0.5)',
        'page("center", 16.5)',
        'chapter("3D")',
        'stage(0)',
        'cube(200, "#4f7cff", -260)',
        'ball(110, "#a855f7", 260)',
        'spin(0.4)',
        'light("dir", "#ffffff", 1.4)',
        'particles(600, 520, 4, "#8ab4ff", 0.2)',
        'title("3D 也还是函数", "rise", 76)',
        '',
        'transition("cut")',
        'page("center", 19)',
        'cover("End", "接下来轮到你了", "小方工作室")',
        '',
        'export()'
      ]
    },
    {
      id: 'assist',
      title: '22. 让 AI 接着写（MCP）',
      lines: [
        'Tempus 自带 MCP，AI 连上来会先看到一份 Copper 写法指南（技能名 tempus-copper.md），里面是函数表、模板、坑。',
        '对 AI 只要说清楚三件事：工程是 Copper 工程（main.co + lib/tempus.co）、要几幕几秒、要不要图表/字幕/3D。',
        '写完让它 read_file 看 lib/tempus.co 里的函数签名再动手，比让它自由发挥稳得多。'
      ],
      code: [
        /* 提问示例，直接抄进 AI 对话框 */
        '用 Tempus 的 MCP 写一条 20 秒 Copper 短片：',
        '六幕，封面 / 要点 / 数据 / 字幕 / 3D / 片尾，',
        '数据幕用 number + chart，字幕幕用 karaoke，',
        '转场分别用 push / wipe / fade / zoom。',
        '先 read_skill tempus-copper.md，再 read_file lib/tempus.co。'
      ]
    },
    {
      id: 'pitfall',
      title: '23. 常见坑',
      lines: [
        '/** 是块注释，可以跨行；/* 是行注释，只到行尾。开头想写一大段说明，用 /**。',
        'import json 必须写在主脚本里，不要写进 lib/tempus.co。',
        '所有时间都是秒。写成帧会得到一条长得离谱的片子。',
        '调用要写括号：title("x")；只写 title 会被当成读一个变量，报「变量 title 没有定义」。',
        'Tempus 对 Copper 只做了一件事：加函数。没有新关键字、没有新写法，别的 Copper 脚本照原样能跑。',
        '死循环会在 20 秒后放弃这次预览，软件本身不会卡死。'
      ]
    }
  ]
};

export const TUTORIALS: Record<'tsx' | 'copper', Tutorial> = { tsx: TSX, copper: COPPER };
