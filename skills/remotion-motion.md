# 动效手感：让画面不像 PPT

> 综合 Remotion 社区动效 Skill（claude-remotion-skill / remotion-motion-graphics-skill）的通用手法，适配 Tempus。

## 八条硬规则

1. **先有意图，再有动画**：每个运动都要回答“观众该看哪里”。没有信息增量的晃动删掉。
2. **预留 2～4 帧的错峰**：同一组元素不要同时入场；按视觉顺序每项延后 2～4 帧。
3. **默认弹簧，不用线性**：位移/缩放用 `spring` 或 `Easing.outCubic`；线性只用于进度条、扫描线、匀速滚动。
4. **入场快、出场更快**：入场 12～20 帧，出场 6～10 帧；停留至少 1 秒。
5. **一个镜头一个主动作**：同时推镜 + 旋转 + 粒子 + 文字弹跳 = 廉价。主动作只留一个。
6. **镜头要有动机**：推近表示强调，拉远表示结束，横移表示对比；不要随机运镜。
7. **质感三件套**：轻颗粒、暗角、微弱色偏；每样都别超过 10% 强度。
8. **结尾必须落稳**：最后 0.5 秒所有运动收束，不要停在半路。

## 弹簧参数速查

| 感觉 | 参数 |
|---|---|
| 轻快回弹 | `{ damping: 10, stiffness: 100 }` |
| 稳、不弹 | `{ damping: 100 }` |
| 明显 Q 弹 | `{ damping: 8, stiffness: 180 }` |
| 厚重慢速 | `{ mass: 2, damping: 14 }` |
| 快速进入 | `spring({ durationInFrames: 12, config: { damping: 18 } })` |

缩放动画加 `output: 'perceptual-scale'`，否则大尺寸时观感会“越放越慢”。

## 三个可复用的动作

### 标题砸落

```tsx
const drop = spring({ frame, fps, durationInFrames: 18, config: { damping: 13, stiffness: 160 } });
translate: `0px ${interpolate(drop, [0, 1], [-60, 0])}px`,
scale: interpolate(drop, [0, 1], [0.86, 1], { output: 'perceptual-scale' }),
```

落点前 2 帧加一次 1～2px 的横向抖动（用 `noise1D`），有“砸”感但不脏。

### Ken Burns 慢推

```tsx
scale: interpolate(frame, [0, durationInFrames], [1.02, 1.12]),
translate: interpolate(frame, [0, durationInFrames], ['0px 0px', '-12px -8px']),
```

只用于静态图/封面；位移不超过画面 2%，否则晕。

### 卡片错峰入场

```tsx
cards.map((card, i) => {
  const p = spring({ frame: frame - i * 3, fps, durationInFrames: 16, config: { damping: 16 } });
  return <Card style={{ opacity: p, translate: `0px ${(1 - p) * 28}px` }} />;
});
```

错峰间隔 2～4 帧；超过 6 帧会显得拖沓。

## 镜头与剪辑

- 推镜：`scale 1 → 1.06`，同时轻微上移，模拟手持。
- 拉镜：`scale 1.08 → 1`，用于揭示全景。
- 横移：`translate X ±4%`，配合前景视差。
- 匹配剪辑：让前后镜头的同一形状/颜色在画面同一位置对齐，切点藏在运动里。
- 动作剪辑：在动作最快的一帧切，观众察觉不到。

## 质感

- 颗粒：内联 SVG `feTurbulence` 或半透明噪点图，`opacity .04～.08`，不要每帧生成。
- 暗角：`radial-gradient(ellipse at center, transparent 55%, rgba(0,0,0,.35) 100%)`。
- 色偏：整体 `filter: saturate(1.05) contrast(1.03)`，不要每帧改。
- 光晕：只给高光元素，`boxShadow` 静态；移动元素用伪元素做光，避免每帧重算。

## 声音

- 画面动作要有对应的声音：砸落 = 低频冲击，卡片 = 轻 click，转场 = whoosh。
- 音乐重音对齐切点；没有音轨时用 `mark()` 标出重音位置。
- 留白比铺满更高级：前 0.3 秒只有环境音，再进主旋律。

## 验收

- 静音看一遍：信息是否清楚、节奏是否拖。
- 关画面听一遍：声音是否有层次、有没有爆音。
- 抽 3 帧问自己：这张截图单独发出去，能不能看懂？
