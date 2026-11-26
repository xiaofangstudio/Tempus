# Remotion Markup 写法（Tempus 适配）

> 整理自 `remotion-dev/skills` 的 `remotion-markup`，并按 Tempus 运行时改写。

## 布局

- 主画面一律 `<AbsoluteFill>` 打底；内部用 `position: 'absolute'` + `left/top/width/height` 精确摆放。
- 需要响应画幅时，从 `useVideoConfig()` 拿 `width` / `height`，用百分比或相对计算，不写死 1920。
- 安全区：标题左右各留 6%～8%，底部字幕留 10%～12%；不要把字贴边。
- 层级用 `zIndex` 明确写，不依赖 DOM 顺序碰运气。
- 装饰元素加 `pointerEvents: 'none'`，避免预览里挡住交互。

## 字号与排版

1920×1080 的经验值：

| 用途 | 字号 |
|---|---|
| 主标题 / 大字报 | 96～180 |
| 副标题 | 48～72 |
| 正文 | 36～52 |
| 字幕 | 40～56 |
| 角标 / 注释 | 24～32 |

- 中文标题用 `fontWeight: 700/800`，字距 `letterSpacing: '-0.02em'` 更紧凑。
- 行高 `1.05～1.25`；长文 `1.4～1.6`。
- 中文字体栈：`"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif`。
- 英文标题可叠 `"Inter", "Helvetica Neue", Arial`。
- 文本容器给 `maxWidth`，开 `overflowWrap: 'break-word'`；需要省略时用 `-webkit-line-clamp`。

## 动画写法

```tsx
const frame = useCurrentFrame();
const { fps } = useVideoConfig();

<div
  style={{
    opacity: interpolate(frame, [0, 0.4 * fps], [0, 1], {
      extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
    }),
    translate: interpolate(frame, [0, 0.5 * fps], ['0px 24px', '0px 0px'], {
      extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
      easing: Easing.outCubic,
    }),
    scale: interpolate(frame, [0, 0.5 * fps], [0.96, 1], {
      extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
      easing: Easing.spring({ damping: 200 }),
      output: 'perceptual-scale',
    }),
  }}
>
  标题
</div>
```

- 一个元素同一条时间线只用一个 `interpolate` 驱动一个属性；不要把透明度、位移、缩放全塞进一个 `transform` 字符串。
- 动画从 0 开始时也要显式夹紧左右，避免负帧过冲。
- 淡出放在 `durationInFrames` 前 0.3～0.6 秒，不要最后一帧突然消失。

## 背景与质感

- 渐变背景：`linear-gradient` / `radial-gradient` 写死在 `style`；不要用 CSS 动画。
- 网格/噪点：用重复渐变或内联 SVG，别每帧生成新 data URL。
- 玻璃拟态：`background: rgba(255,255,255,.08)` + `border: 1px solid rgba(255,255,255,.16)` + 轻 `backdropFilter`；导出时若卡，去掉 blur 改半透明底色。
- 阴影只在静态元素上用；移动中的元素用 `boxShadow` 会拖慢逐帧截图。

## 图片与图标

```tsx
<img src={staticFile('assets/logo.png')} style={{ width: 120, height: 120, objectFit: 'contain' }} />
```

- 图标优先内联 SVG：`<svg viewBox="0 0 24 24">`，可任意改色、放大不糊。
- 位图必须带 `width/height`，避免加载后跳动。
- 不要用 Remotion 的 `<Img>` / `<CanvasImage>` / `@remotion/shapes`，Tempus 没有这些包。

## 音频

```tsx
<Audio
  src={staticFile('assets/bgm.mp3')}
  volume={interpolate(frame, [0, 30, 120, 150], [0, 0.8, 0.8, 0], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  })}
/>
```

- 音频只在合成根节点放一次；不要每个场景重复放同一首。
- 人声、BGM、SFX 分层写，各自算音量。
- 需要“闪避”时，人声出现区间把 BGM 音量压到 0.2～0.35。

## 常见错误

- ❌ `transition: 'all .3s'`：导出不推进。
- ❌ `animation: spin 2s infinite`：导出每帧同一角度。
- ❌ 在组件里 `useState` 记录“已出现”：导出时状态不随帧重置。
- ❌ `Math.random()` 做粒子：每帧闪。
- ❌ `left` / `top` 每帧插值：触发重排，改用 `translate`。
- ❌ 在 4K 图上每帧做 `filter: blur(20px)`：渲染时间爆炸。

## 交付前

- 用 `export_still` 抽第 0、1/3、2/3、最后一帧。
- 检查标题/字幕安全区、图片是否丢、字体是否回退。
- 把检查结果写进回复，不要只说“已完成”。
