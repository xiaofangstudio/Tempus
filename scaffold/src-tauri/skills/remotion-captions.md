# 字幕与逐词高亮

> 参考 `remotion-dev/skills` 的 captions 章节；Tempus 没有 `@remotion/captions`，用帧号自己算。

## 数据结构

```ts
type Caption = {
  text: string;
  startMs: number;
  endMs: number;
  timestampMs?: number | null;
};
```

- 时间统一用毫秒；帧号换算：`ms = (frame / fps) * 1000`。
- 逐词字幕把每个词/字单独一条，`text` 里保留前导空格，避免拼接后粘连。
- 一页最多 2 行；每行 12～18 个中文字符（1920 宽，56px 字号）。
- 一句话超过 2 行就拆页；`pageBreakAfter` 可省略，按时间断句。

## 渲染

```tsx
const frame = useCurrentFrame();
const { fps } = useVideoConfig();
const now = (frame / fps) * 1000;

const page = captions.filter((c) => now >= c.startMs && now < c.endMs);

<div style={{
  position: 'absolute', left: 0, right: 0, bottom: 90,
  display: 'flex', justifyContent: 'center', gap: 4,
  fontFamily: '"Microsoft YaHei", "PingFang SC", sans-serif',
  fontSize: 52, fontWeight: 700, color: '#fff',
  textShadow: '0 2px 12px rgba(0,0,0,.55)',
}}>
  {page.map((c) => {
    const active = c.timestampMs != null && now >= c.timestampMs;
    return (
      <span key={c.startMs} style={{
        color: active ? '#ffd84d' : '#fff',
        scale: active ? 1.04 : 1,
        opacity: active ? 1 : 0.86,
      }}>{c.text}</span>
    );
  })}
</div>
```

- `active` 用 `timestampMs` 判断，没有就退化为 `now >= startMs`。
- 高亮用颜色 + 轻微放大；不要用 CSS transition，直接按帧算。
- 字幕出现/消失可加 4～6 帧的 `opacity` / `translate`，但不要每词都弹跳。

## 排版规则

- 底部安全区：距底 8%～12%；短视频竖屏距底 15%～20%（避开平台 UI）。
- 字幕宽度不超过画面 80%，超出自动换行。
- 描边/阴影至少一种，保证亮背景可读；不要纯白字直接压白墙。
- 一句话内不要混用两种字体/字重；关键词可以用主题色。
- 中英混排时，英文用同一字号的 0.9 倍，避免视觉跳。

## 音频对齐

- 字幕时间必须来自真实音频/口播，不能凭感觉估。
- 如果只有文案没有音频：中文按 4.5 字/秒、英文按 2.5 词/秒估，再留 0.2 秒尾部。
- 每句字幕至少停留 1.0 秒；少于 0.8 秒观众读不完。
- 句间留 2～4 帧空隙，避免两页糊在一起。

## 逐词卡拉 OK

```tsx
const words = [
  { text: '今天', startMs: 0, endMs: 900, timestampMs: 200 },
  { text: '我们', startMs: 900, endMs: 1800, timestampMs: 1000 },
];
```

- 每个词独立 `<span>`，按 `timestampMs` 切换高亮。
- 已唱过、正在唱、未唱三种状态用三种颜色/透明度，不要只做“跳一下”。
- 逐词高亮适合短视频；长访谈用整句字幕更稳。

## 自检

- 字幕是否超出安全区、是否被人物/产品挡住？
- 最长句是否超过 2 行？
- 每句停留是否 ≥1 秒？
- 高亮切换是否和音频对得上？
- 导出静帧抽查字幕最密的一帧。
