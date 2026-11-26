# 从一句话到可渲染的片：创作流程

> 整理自 `remotion-dev/skills` 的 `remotion-create`，适配 Tempus 的 `registerComposition` 与项目结构。

## 先别写代码：先定 6 件事

1. **片长**：几秒？`durationInFrames = 秒 × fps`。
2. **画幅**：16:9 / 9:16 / 1:1；先定画幅再排版，别写完再改。
3. **观众**：给谁看？决定字号、信息密度、语速。
4. **一句话卖点**：全片只推一个核心信息。
5. **分镜表**：每个镜头一行——时间、画面、文字、运动、声音。
6. **素材**：图片/音频/字体先导入 `assets/`，不要边写边找。

## 分镜表模板

| # | 时间 | 画面 | 屏幕文字 | 主动作 | 声音 |
|---|---|---|---|---|---|
| 1 | 0.0–1.5s | 产品特写 | 标题 | 标题砸落 | 低频 impact |
| 2 | 1.5–4.0s | 使用场景 | 一句卖点 | 镜头慢推 | BGM 进 |
| 3 | 4.0–7.0s | 三个功能卡 | 功能点 | 错峰入场 | click ×3 |
| 4 | 7.0–9.0s | Logo + CTA | 网址 | 收束 | 尾音 |

## 工程结构

```text
src/
  index.tsx          // registerComposition + 组合场景
  scenes/
    Hook.tsx         // 0–1.5s
    Demo.tsx         // 1.5–4.0s
    Features.tsx     // 4.0–7.0s
    Outro.tsx        // 7.0–9.0s
assets/
  logo.png
  bgm.mp3
```

- 一个镜头一个文件；不要把所有 JSX 塞进入口。
- 文案、颜色、时间点抽成模块级常量；组件只负责画面。
- 入口只做 `Sequence` 编排和 `registerComposition`，不写具体动画。

## 入口骨架

```tsx
import React from 'react';
import { AbsoluteFill, Sequence, registerComposition } from 'tempus';
import { Hook } from './scenes/Hook';
import { Demo } from './scenes/Demo';
import { Features } from './scenes/Features';
import { Outro } from './scenes/Outro';

const Main = () => (
  <AbsoluteFill style={{ background: '#0b1220' }}>
    <Sequence from={0} durationInFrames={45}><Hook /></Sequence>
    <Sequence from={45} durationInFrames={75}><Demo /></Sequence>
    <Sequence from={120} durationInFrames={90}><Features /></Sequence>
    <Sequence from={210} durationInFrames={60}><Outro /></Sequence>
  </AbsoluteFill>
);

registerComposition({
  id: 'promo',
  width: 1920, height: 1080, fps: 30, durationInFrames: 270,
  component: Main,
});
```

## 写作顺序

1. 先写静态版：只摆画面和文字，不加动画；导出静帧看构图。
2. 再加主动画：每个镜头只加一个主运动。
3. 再加转场：8～20 帧重叠。
4. 最后加声音：BGM、SFX、字幕时间。
5. 每步都抽帧检查，不要一口气写完再渲。

## 常见返工原因

- 画幅定太晚：竖屏素材按横屏排版，全部重来。
- 字号太小：手机上看不清；先按 1920 宽 48px 正文起。
- 镜头太多：9 秒塞 8 个卖点，观众一个都记不住。
- 动画太满：每个元素都在动，没有视觉焦点。
- 素材没导入：`staticFile` 指向不存在的文件，预览空、导出丢。

## 交付前

- 片长误差 ≤1 帧；总时长 = 各段 `durationInFrames` 之和。
- 每个镜头至少抽 1 帧检查。
- 结尾留 0.5～1 秒，不要最后一帧还在动。
