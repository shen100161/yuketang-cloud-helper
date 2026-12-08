# 雨课云助手 — Design System (`DESIGN.md`)

> 依据已安装的 `ui-ux-pro-max`、`design-taste-frontend`、`impeccable`（Operate 模式 + Craft Floor）与 `emil-design-eng` 共同制定。

## 1. Visual World & Mode
- **Surface Mode**: `Operate`（移动端课堂操作台与云端监测面板）。首要目标是**高频扫视清晰度、低误操作、紧急发题一眼触达**，摒弃模板化堆砌与炫技式装饰。
- **Color Palette**（亮色高对比纸感表面）：
  - Canvas: `#F8FAFC`
  - Surface / Card: `#FFFFFF`（单一层次 `1px solid #E2E8F0`，拒绝嵌套卡片与“阴影+边框双叠鬼影卡片”）
  - Muted Surface: `#EEF2F7`
  - Primary Brand: `#2563EB`（Trust Cobalt，保证按钮白字对比度 >= 4.5:1）
  - Urgent Action / Semi-Auto CTA: `#EA580C`（Signal Orange，专用于半自动倒计时待确认与动态签到强告警）
  - Live Connected: `#059669`
  - Destructive: `#DC2626`
  - Primary Ink: `#0F172A` / Secondary Ink: `#475569`

## 2. Typography & Browser Surfaces
- **Font Family**: `'Plus Jakarta Sans', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', system-ui, sans-serif`
- **Tabular Numerals**: 倒计时、配额、百分比与时间戳一律使用 `font-variant-numeric: tabular-nums`。
- **No Eyebrows / No Gradient Text**: 标题靠字重与字号建立层级，不堆叠多余小标眉（kicker）或渐变花字。
- **Browser Chrome Polish**: 定制 `::selection`、`caret-color`、细滚动条与 `focus-visible` 焦点环。

## 3. Motion Tokens（Emil Kowalski 规范）
- `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`（入场/退场与交互反馈，永不使用 `ease-in`）
- `--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1)`（屏幕内位移动效）
- `--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)`（抽屉与弹层）
- **Duration Budget**: 按钮按压 `120ms`（`:active { transform: scale(0.97) }`）、浮层/下拉 `180ms`（从 `scale(0.96)` 起步，永不 `scale(0)`）、弹窗 `220ms`、Sonner 通知 `400ms`。
- **Accessibility & Touch**: 强制附带 `@media (prefers-reduced-motion: reduce)` 与 `@media (hover: hover) and (pointer: fine)` 指针保护。
