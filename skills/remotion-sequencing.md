# 序列、时间边界与转场

> 整理自 `remotion-dev/skills` 的时间/序列章节，适配 Tempus 的 `<Sequence>`、`<Series>`、`<Freeze>`。

## 先定时间边界

- **一个镜头 = 一个独立组件**：进场、停留、退场都写在组件内部。
- 父级只负责 `from` 和 `durationInFrames`；子级只关心自己的局部帧 0 → N。
- 多条素材共享同一条时间线时，把时间边界放在共同父级，避免子元素各自算绝对帧。
- 同一时间只出现一个全屏场景；需要转场时让前后两个场景重叠 8～20 帧。

```tsx
<Sequence from={0} durationInFrames={90}>
  <SceneA />
</Sequence>
<Sequence from={78} durationInFrames={96}>
  <SceneB />
</Sequence>
```

`SceneB` 内部从 0 开始，8 帧重叠正好做交叉溶解。

## Sequence 的三个常见用法

### 延迟入场

```tsx
<Sequence from={2 * fps} durationInFrames={4 * fps}>
  <LogoReveal />
</Sequence>
```

### 限制停留时长

```tsx
<Sequence from={0} durationInFrames={45}>
  <Flash />
</Sequence>
```

### 局部坐标

`<Sequence>` 内部 `useFrame()` 从 0 开始；外层 60 帧，内层第 0 帧就是外层 60 帧。永远用局部帧写动画。

## Series：首尾相接

```tsx
<Series>
  <Series.Sequence durationInFrames={45}><A /></Series.Sequence>
  <Series.Sequence durationInFrames={75}><B /></Series.Sequence>
  <Series.Sequence durationInFrames={60}><C /></Series.Sequence>
</Series>
```

- 适合口播分句、产品卖点逐条、教程步骤。
- 每段时长从文案字数估：中文口播约 4～5 字/秒；字幕条停留至少 1.2 秒。
- 需要转场时不要用 Series 硬切，改成重叠的 Sequence。

## 转场：只用帧驱动

### 交叉溶解

```tsx
const t = interpolate(frame, [0, 12], [0, 1], {
  extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
});
```

前场景 `opacity: 1 - t`，后场景 `opacity: t`。两个场景必须同时挂载。

### 推镜切换

前场景 `scale: 1 → 1.08`、`opacity: 1 → 0`；后场景 `scale: 0.96 → 1`、`opacity: 0 → 1`。8～14 帧完成。

### 遮罩擦除

用 `clipPath: inset(0 ${100 - p}% 0 0)` 或 `clipPath: circle(${p}% at 50% 50%)`，`p` 由 `interpolate` 算。不要用 CSS `transition`。

### 硬切

硬切不是“懒”，是节奏。访谈、快剪、鼓点视频里硬切比溶解更有力；切点对齐鼓点/重音。

## Freeze 与定格

```tsx
<Freeze frame={30}>
  <Scene />
</Freeze>
```

适合做“时间暂停”特效、封面帧、漫画分格。定格期间内部帧号固定，不要在内部再写动画。

## 标记

```tsx
mark(90, '副歌');
mark(180, 'CTA');
```

`mark()` 在组件体内每帧执行是安全的，相同帧只登记一次。时间轴上会显示，方便对音频和剪辑点。

## 节奏经验

- 开场 0～3 秒必须有信息或运动，不能空镜。
- 每 2～4 秒换一次构图/景别/信息密度；超过 5 秒不动会困。
- 转场时长 8～20 帧；太快像闪屏，太慢像卡顿。
- 结尾留 0.5～1 秒呼吸，不要最后一帧还在运动。
- 同一支片子里转场方式不超过 2 种，保持语法统一。

## 自检

- 每个 Sequence 的 `from + durationInFrames` 是否落在总时长内？
- 重叠转场的两个场景是否都挂载了？
- 内层动画是否误用了绝对帧号？
- 最后一帧是否停在预期画面？
