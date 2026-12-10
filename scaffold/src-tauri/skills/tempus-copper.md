# 在 Tempus 里写 Copper 场景（AI 必读）

这份是给要动 `.co` 脚本的人（或模型）看的。读完你就能直接写出一条能渲染的片子，不需要猜任何语法。

## 0. 一句话说清

Tempus 的 Copper 工程 = Copper 语言 + 一个函数库 `lib/tempus.co`。
Tempus 对 Copper 只做了一件事：**加函数**。没有新关键字、没有新语法、没有中文语法。
关键字（fn / str / int / float / bool / list / dict / if / else / while / for / return / import / export）全是英文；中文只出现在**字符串和注释**里。

## 1. 工程结构

```
工程/
  main.co              入口（project.json 的 entry 指向它）
  lib/tempus.co        场景库（不要改，照着调）
  project.json         宽高 / 帧率 / 时长 / entry
  assets/              图片、音频、视频
```

`main.co` 开头固定两行，结尾必须 `export()`：

```copper
import json
import "lib/tempus.co"

scene(15)                  /* 片长 15 秒，帧率默认 30 */
color("#0b0e14")           /* 背景 */
theme("#4f7cff", "#a855f7")

page("center", 0)
title("标题")

export()                   /* 不写这句就「脚本跑完了，但没有交出场景」 */
```

## 2. 语法铁律（照这个写不会报错）

| 事情 | 正确写法 | 错的写法 |
|---|---|---|
| 调用函数 | `title("x")` | `title`、`title "x"` |
| 缩进成块 | 四个空格，靠缩进表达块 | `{ }` |
| 声明变量 | `str s = "a"` / `int n = 3` / `float f = 1.5` / `bool b = true` / `list l` / `dict d = {}` | 不带类型 |
| 改 list 元素 | `__layers[i]["x"] = 10`（或 `replace l i with v`） | 变量赋值是**拷贝**，改副本不会影响原层 |
| 字符串拼 | `join("a", 1, "b")` | `+` 拼数字不可靠 |
| 注释 | `/* 到行尾` 或 `/** 可跨行 */` | `/*` 不是块注释，第二行会被当代码 |
| 中文标点 | 只出现在字符串里 | 注释里别写「」（全角括号、顿号会报「无法识别的字符」） |
| 时间 | 全部是**秒**（`scene(15)`、`page("center", 6)`） | 写帧号会得到长得离谱的片子 |
| 循环 | `while (i < n)`，条件先算好 | 不要靠 break |
| 转字符串 | `join("", n, "")` | 直接 `str(n)` 不行 |

另外：`if (dict["k"] != null)` 可以安全判断字段存在；函数内可以改全局变量；`strlen()` 是**字符数**（中文一个字算一个）。

## 3. 排版怎么走（不写坐标也能排）

`page(锚点, 秒)` 起一页，之后每加一个元素，游标自动往下走：

- `page("center")` 居中页，`page("top")` 顶部对齐，`page("bottom")` 底部对齐
- 第二个参数是这一页的起始秒；上一页在这一刻收尾
- 元素按调用顺序往下排，垂直间距自动算（块和文字混排也不会叠）
- `space(40)` 手动空一行，`balance()` 整页垂直居中
- `at(sec)` / `wait(sec)` / `hold(sec)` 调时间轴，`chapter("名字")` 在时间轴打点

## 4. 函数表（全部，按用途分组）

### 4.1 骨架与舞台
`scene(秒, fps=30)` `canvas(w,h)` `color(色)` `theme(主色, 副色, 字色)` `page(锚点, 秒)` `chapter(名, 秒)` `export()` `exportTo(路径)`

色板：`accent()` `second()` `ink()` `muted()`

### 4.2 文字与版式
`title(文字, 动效="rise", 字号=110)` `subtitle(...)` `note(...)` `bullet(文字)` `text(文字, x, y, 字号, 色, 字重, 动效)` `rule(占比)` `space(px)` `balance(pad)` `footer(左文字, 显示页码=true)`

动效词只有五个：`rise` `fade` `pop` `left` `right`

### 4.3 图元（2D）
`box(w,h,色,圆角)` `dot(直径,色)` `ring(直径,线宽,进度,色)` `bar(占比,进度,色)` `poly(点串,色)` `fill(起色,止色,w,h,圆角)` `img(src,w)` `path(d, w,h, 色, 线宽, 填充)` `polyline(点串,色,线宽)` `ellipse(w,h,色,线宽)` `arc(半径, 起角, 止角, 色, 线宽)` `video(src,w,h,循环)` `group(x,y,w,h)` + `group_end()`

`path` 的 d 是标准 SVG 指令，坐标以这一层中心为原点（例：`path("M-200,0 L0,-160 L200,0 Z", 400, 320, "#4f7cff")`）。

### 4.4 组件（整块）
`cover(大标题, 副标, 落款)` `slide(标题, 要点list, 秒, 锚点)` `card(标题, 正文, w, h)` `kpi(数值, 说明, w, h)` `quote(引文, 出处)` `chip(标签)` `steps(条目list)` `number(数值, 说明, 时长, 小数位, 字号)` `table(表头list, 行list, w, 行高, 字号)` `code(行list, w, 字号, 标题)` `chart(数值list, w, h, 色)` `line_chart(数值list, w, h, 色)` `photo(图片, w, h, 时长, 推近倍数)` `photo_at(图片, x, y, w, h)`

### 4.5 字幕
`caption(一句, 字号=38, y=底)` 单句；`karaoke(一句, 秒, 字号, y, 亮色)` 逐字亮起。两者写完都会自动把时间让给下一句，默认高度不重叠。

### 4.6 排布
`row(间距)` + `row_end()` 横排；`grid(列数, 间距)` + `grid_end()` 网排；`stagger(每层错开帧数)` 让同页元素依次入场。

### 4.7 效果
`glow(px,色)` `edge(px,色)` `shadow(x,y,px,色)` `mask(裁剪串)` `blend(混合模式)` `blur(px,时长)` `gradient_angle(度)` `text_gradient(角度, 起色, 止色)` `text_outline(px, 色)` `pen(比例, 色)` `tint(css)` `typewriter(每秒字数)`

`mask` 传 CSS 裁剪串：`mask("inset(0 round 20px)")`、`mask("circle(50%)")`、`mask("polygon(0 0,100% 0,100% 60%,0 100%)")`

### 4.8 时间轴与补间
`key(属性, 起值, 止值, 时长, 缓动, 循环)` 万能；等价糖：`drift(dx,dy)` `grow(倍数)` `turn(度)` `dim(透明度)` `blur(px)` `width(px)` `height(px)` `fontsize(px)` `progress(值)` `pulse()` `float(px)` `spin_forever()` `along(路径d)`

属性名可用：`dx dy scale rotate opacity blur dist w h size spacing radius progress stroke chars count`

缓动名：`linear` `easeIn` `easeOut` `easeInOut` `outCubic` `inOutCubic` `outBack` `outElastic` `outQuint`

### 4.9 背景
`grain(强度)` `grid_bg(格距, 色)` `vignette(强度)` `dotfield(间距, 点径, 色)` `dark_theme()` `light_theme(主色)`

这四个背景层永远垫在最底层、不占排版游标。

### 4.10 页间转场
`transition(类型, 秒)` 写在 `page(...)` **之前**，决定上一页整页怎么走：
`fade` `push`（左推）`back`（右推）`up`（上推）`zoom`（缩放淡出）`wipe`（擦走）`cut`（硬切）

### 4.11 声音
`music(src, 音量, 起秒)` `sound(src, 起秒, 音量)` `volume(v)` `beats(bpm, 拍数, 偏移)` 生成拍点标记

### 4.12 3D
- 舞台：`stage(环绕角)`
- 几何：`cube(尺寸,色,x)` `ball(半径,色,x)` `solid("box|sphere|plane|cylinder|cone|torus|ring|tetra|octa|dodeca", 尺寸, 色, x, y, z)` 以及快捷函数 `plane` `cylinder` `cone` `torus` `ring3d` `tetra` `octa` `dodeca`
- 材质：`mat(粗糙度, 金属度, 自发光色, 线框, 透明度)`
- 灯光：`light("ambient|dir|point", 色, 强度, x, y, z)`
- 相机：`camera(距离, 环绕角, 俯仰角, 注视高度, 视角)`
- 粒子：`particles(数量, 扩散, 尺寸, 色, 转速)`
- 旋转：`spin(速率)` `spin_axis(x, y)`

3D 层永远垫在 2D 下面，和 2D 同画面叠加；位置由确定性哈希算出，拖到任何一帧都一模一样。

## 5. 三套直接能用的模板

### 5.1 竖屏短视频（9:16，字幕 + 卡点）
```copper
import json
import "lib/tempus.co"

scene(12)
canvas(1080, 1920)
color("#0b0e14")
theme("#4f7cff", "#a855f7")
grain(0.06)

page("center", 0)
chapter("钩子")
title("一句话钩子", "pop", 92)
subtitle("七秒之内必须说清楚")

page("center", 4)
chapter("正片")
karaoke("这一句会一个字一个字亮起来", 2.5, 52)
karaoke("下一句自动接上，不用自己算时间", 2.5, 52)
footer("小方工作室")

page("center", 8)
chapter("收尾")
cover("关注我", "下一条更狠", "小方工作室")

export()
```

### 5.2 数据汇报页
```copper
page("top", 0)
chapter("数据")
title("这一季的账", "rise", 82)
number(126595, "累计运行次数", 1.4, 0, 96)
table(["指标", "本季", "同比"], [["活跃", "12.8 万", "+18%"], ["留存", "41%", "+6%"]], 1140, 82, 34)
chart([12, 26, 40, 58, 72, 95], 900, 300)
balance()
footer("小方工作室")
```

### 5.3 3D 产品页
```copper
page("center", 0)
chapter("产品")
stage(0)
cube(220, "#4f7cff", -280)
torus(180, "#a855f7", 0, -40, -140)
ball(120, "#22d3ee", 280)
mat(0.3, 0.6, "#000000", false, 1)
spin(0.4)
spin_axis(1, 0.6)
light("dir", "#ffffff", 1.5, 320, 460, 700)
light("point", "#4f7cff", 1.2, -300, -200, 500)
camera(900, 18, 10, 0, 45)
particles(700, 620, 4, "#8ab4ff", 0.2)
title("它转起来了", "rise", 76)
```

## 6. 十条最常见的坑

1. 结尾忘写 `export()` → 报「脚本跑完了，但没有交出场景」。
2. 调用没写括号 → 报「变量 title 没有定义」。
3. `/*` 当块注释用 → 第二行被当代码，报「这条语句看不懂」。
4. 注释里出现全角「」或顿号 → 报「无法识别的字符」。
5. 时间是帧不是秒 → 片子变成几小时。
6. 把 `int` 当 `float` 用导致整型截断 → 小数用 `float` 声明。
7. 想改某一层的属性，结果改的是拷贝 → 必须 `__layers[i]["字段"] = 值`。
8. `page` 之后直接堆元素，忘了先 `title/subtitle` → 内容全挤在同一个 y。
9. 3D 放在 2D 之后想盖住文字 → 3D 永远在最底层，文字要盖就在 3D 之后写。
10. 循环里没有终止条件 → 预览 20 秒后放弃（软件不会卡死），但你什么也看不到。

## 7. 写完之后怎么验

- 在 Tempus 里：`write_file` 会自动触发应用内重编译，编译信息在底部状态栏；错了一行会直接告诉你第几行。
- 命令行：`cd src-tauri/copper; cargo run --quiet --example run -- <脚本绝对路径>`，stdout 里会打印场景 JSON（含 `layers`）。
- 想确认某一帧长什么样：MCP 的 `export_still`（comp_id + frame）导一张 PNG 出来看。

## 8. 给 AI 的开口模板

> 用 Tempus MCP 写一条 20 秒 Copper 短片，六幕：封面 / 要点 / 数据 / 字幕 / 3D / 片尾。
> 先 read_skill tempus-copper.md，再 read_file lib/tempus.co 确认函数签名。
> 数据幕用 number + chart，字幕幕用 karaoke，转场依次 push / wipe / fade / zoom。
> 只要 Copper 本来的语法，不要自造关键字。

## 9. 边界

- 不要给 Copper 加语法、加关键字、加中文语法；需要新能力就在 `lib/tempus.co` 里加函数（`fn`）。
- 不要改 `src-tauri/copper` 里的 parser（那是原版 Copper）。
- 复杂形状用 `path` 手写 SVG，比堆一堆图元更稳。
