# 性能：写不卡的动画，用不卡的 Tempus

> 参考 `remotion-dev/skills` 的性能建议，并补上 Tempus 桌面端的实测经验。

## 代码层：每帧只做必须做的事

### 1. 把 `useCurrentFrame()` 放进最小的组件

```tsx
// ❌ 整个场景每帧重渲染，所有子组件跟着重算
const Scene = () => {
  const frame = useCurrentFrame();
  return <><Bg /><HeavyList frame={frame} /><Footer /></>;
};

// ✅ 只有真正动的叶子订阅帧
const Scene = () => <><Bg /><MovingTitle /><Footer /></>;
const MovingTitle = () => {
  const frame = useCurrentFrame();
  return <div style={{ opacity: interpolate(frame, [0, 20], [0, 1]) }}>标题</div>;
};
```

### 2. 静态数据放模块级

颜色表、字幕数组、随机种子、路径字符串不要写在组件体里每帧重建。

### 3. 不在每帧做 O(n) 大全量计算

- 500 个粒子：预计算 `x/y/phase` 数组，每帧只算可见的 `translate`。
- 字幕：先按 `startMs/endMs` 建索引，不要每帧 `filter` 全部字幕。
- 图表：数据只算一次，每帧只插值长度/透明度。

### 4. 只动合成属性

优先 `opacity` / `translate` / `scale` / `rotate`。避免每帧改 `width`、`height`、`top`、`left`、`margin`、`fontSize`，这些会触发布局重排。

### 5. 重效果静态化

- `boxShadow`、`filter: blur()`、`backdropFilter` 不要逐帧改参数。
- 大图不要每帧 `filter: blur`；先用 CSS 做一层静态模糊底图。
- 噪点/颗粒用一张静态 PNG/SVG 叠层，不要每帧生成 canvas。

### 6. 图片先解码

- 图片给明确 `width/height`，加 `decoding="async"`。
- 首帧依赖的图不要等 `onLoad` 才显示；用 `opacity` 控制，图片提前挂载。
- 4K 图先缩到实际显示尺寸再放进工程，别让浏览器每帧采样 8000px 原图。

### 7. 导出并行，但别过量

- Tempus 默认按 CPU 核数自动选并行路数；32 核建议 8 路，不是 32 路。
- 每路独立无头浏览器 + ffmpeg；路数太多会抢内存和编码线程。
- 极速模式（JPEG 92）适合预览/草稿；最终交付再关掉走无损 PNG。

## 应用层：Tempus 自己的不卡策略

1. **预览 iframe 逐帧走，React 状态约 15fps 更新**：画面仍 30/60fps，时间轴/帧号不拖垮整个工作台。
2. **`EditorPane` / `RightPanels` 是 memo**：传给它们的回调必须 `useCallback` 稳定，否则每帧都重渲染整个 Monaco 编辑器/右侧面板。
3. **素材缩略图串行加载**：一次只读一张，不并发 80 张原图。
4. **编译防抖 140ms**：连续打字只在停手后编译一次；不要在 `onChange` 里同步编译。
5. **预览 `srcDoc` 不随帧变化**：帧变化只调 `iframe.contentWindow.__seek(frame)`，不要重建 iframe。
6. **面板用 `contain: layout paint`**：减少局部重排影响范围（谨慎用于需要溢出的区域）。
7. **背景模糊适度**：`backdrop-filter: blur(22px)` 在低端核显上很贵；卡就降到 8～12px 或关闭。

## 自测方法

- 用 1080p/30fps、150 帧、20 个图片图层跑一遍播放，观察任务管理器 GPU/CPU。
- 播放时拖动时间轴，检查编辑器是否还流畅输入。
- 导出计时：记录 fps 均值；低于 3 帧/秒先查大图、blur、阴影、并行路数。
- 对比开关「极速模式」的导出时间；差异过大说明截图编码是瓶颈，不是动画。
- 大工程（>50 个素材）打开计时；超过 3 秒查素材扫描/缩略图并发。

## 红线

- 不要在 `useFrame` 组件里 `setState`。
- 不要在渲染函数里 `fetch` / 读文件 / 解析大 JSON。
- 不要每帧 `new Array` / `new Map` 几千项。
- 不要为了“高级感”全屏叠三层 `blur(40px)`。
