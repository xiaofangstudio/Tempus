# Remotion 官方最佳实践（总纲）

> 整理自开源仓库 `remotion-dev/skills` 的 `remotion-best-practices`（v4.0.546）。
> 在 Tempus 里使用时，import 改成 `tempus`，其余思路通用。

## 先记住四条铁律

1. **画面是帧的纯函数**：给定 `frame`，输出必须唯一。禁止 `Math.random()`、`Date.now()`、跨帧可变状态。
2. **把 `useCurrentFrame()` 放在最小的叶子组件里**：标题、字幕、音量条各自订阅帧；不要让整个场景每帧重渲染。
3. **动画写在 `interpolate()` / `spring()` 里**，并且尽量直接写在 `style` 上；不要先算成变量再塞进 `transform` 字符串。
4. **禁止 CSS `transition` / `animation` / `@keyframes` 主动画**：逐帧截图不会按帧推进它们，导出必闪。

## 时间与缓动

```tsx
const frame = useCurrentFrame();
const { fps, durationInFrames } = useVideoConfig();

opacity: interpolate(frame, [0, 0.3 * fps], [0, 1], {
  extrapolateLeft: 'clamp',
  extrapolateRight: 'clamp',
  easing: Easing.bezier(0.16, 1, 0.3, 1),
}),
scale: interpolate(frame, [0, 0.25 * fps], [0.92, 1], {
  extrapolateLeft: 'clamp',
  extrapolateRight: 'clamp',
  easing: Easing.spring({ damping: 200 }),
  output: 'perceptual-scale',
}),
```

- 秒数一律 `n * fps`，不要写死帧号。
- 位移动画优先用 CSS 独立属性 `translate` / `scale` / `rotate`，少拼 `transform` 字符串。
- 多个关键帧可以给 `easing` 传数组，长度 = 关键帧数 - 1。
- 需要机械感/定格感时用 `posterize: 3`，不要降项目帧率。

## 结构与时间边界

- 多场景用 `<Sequence from durationInFrames>`；内部 `useFrame()` 从 0 重新计数，别拿绝对帧号判断。
- 连续片段用 `<Series>`；同一时间边界要共享时，把 `from` / `durationInFrames` 放在共同父级。
- 需要“钉住”某一帧用 `<Freeze frame>`。
- 每个独立片段、字幕、音频都应该是自己的 JSX 节点，方便后续接参数面板和时间轴。

## 素材

- 图片：Tempus 用普通 `<img src={staticFile('assets/x.png')}>`；不要用 Remotion 的 `<Img>`。
- 音频：用 `<Audio src={staticFile('assets/bgm.mp3')} volume={...}>`，音量逐帧求值。
- 字体：本地字体可用 `@font-face` + 工程内相对路径；默认优先系统中文字体栈，避免导出时字体缺失。
- 视频素材暂不支持逐帧定位，别直接搬 `<Video>` / `<OffthreadVideo>`。

## 性能

- 不在组件顶层做重计算；静态数据、颜色表、字幕数组放到模块级常量。
- 每帧只做 O(可见元素) 的插值，不对几千项做 `map`。
- 动画只碰 `opacity` / `translate` / `scale` / `rotate`；不要每帧改 `width`、`height`、`top`、`left` 触发重排。
- 大阴影、`backdrop-filter`、`filter: blur()` 不要逐帧变参数。
- 组件树按“谁需要帧”拆细；父级不订阅帧，子级订阅。

## 出片前自检

1. 第 0 帧、关键帧、最后一帧各导出静帧看一眼。
2. 检查文字是否超出安全区、图片是否丢失、字体是否回退。
3. 检查首帧是否空图（图片/字体还没就绪）。
4. 检查时长是否正好等于 `durationInFrames / fps`。
5. 用 MCP `export_still` 抽帧、`render_video` 出片，别只看预览。

## 相关技能

- 写法细节：`remotion-markup.md`
- 时间与转场：`remotion-sequencing.md`
- 字幕：`remotion-captions.md`
- 动效手感：`remotion-motion.md`
- 性能：`remotion-performance.md`
- 验收：`remotion-delivery.md`
