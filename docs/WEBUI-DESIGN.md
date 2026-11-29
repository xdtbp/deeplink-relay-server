# WebUI 视觉规范（Linear 风格）

来源：`awesome-design-md/design-md/linear.app/DESIGN.md`（VoltAgent 收集的设计规范库）。
本文件只记录**本项目实际采用的** token 与映射，避免以后改样式时到处找依据。

## 1. 设计原则

1. **表面阶梯代替阴影**：层级用 4 级背景色表达，深色主题下**完全不用阴影**。
2. **唯一强调色 lavender**：只用于品牌标、主按钮、聚焦环、选中态；不做大面积填充。
3. **hairline 边框**：1px，比背景略亮一档，靠它勾出卡片边界。
4. **克制的动效**：hover 只改背景/边框，位移最多 2px。

## 2. 颜色 token

| 变量 | 深色（基准） | 浅色（inverse 推导） | 用途 |
| --- | --- | --- | --- |
| `--bg` | `#010102` | `#f7f8fa` | canvas：页面底色 |
| `--card` | `#0f1011` | `#ffffff` | surface-1：卡片、输入框 |
| `--card-2` | `#18191a` | `#f2f3f5` | surface-2：hover、弹层、选中 |
| `--border` | `#23252a` | `#e5e7eb` | hairline：卡片/分割线 |
| `--border-strong` | `#34343a` | `#cfd2d8` | 输入框聚焦边框、弹层边框 |
| `--text` | `#f7f8f8` | `#16171a` | ink：正文/标题 |
| `--muted` | `#8a8f98` | `#61666e` | ink-subtle：次要文字 |
| `--brand` | `#5e6ad2` | `#5e6ad2` | lavender：唯一强调色 |
| `--brand-hover` | `#828fff` | `#4c56b8` | 深色变亮、浅色变深 |
| `--brand-soft` | `rgba(94,106,210,.14)` | `rgba(94,106,210,.10)` | 选中底、pill 底 |
| `--brand-line` | `rgba(94,106,210,.38)` | `rgba(94,106,210,.32)` | 聚焦环、选中边框 |
| `--ok` | `#4ade80` | `#27a644` | 成功 |
| `--warn` / `--danger` | `#fbbf24` / `#f87171` | `#b45309` / `#d92d20` | 警告/危险 |

## 3. 圆角

| 变量 | 值 | 用途 |
| --- | --- | --- |
| `--radius` | 12px | 卡片（Linear `rounded.lg`） |
| `--radius-sm` | 8px | 按钮、输入框（`rounded.md`） |
| `--radius-xs` | 5px | 小按钮、chips（`rounded.xs`） |
| pill | 999px | 状态徽章、进度条 |

## 4. 关键组件做法

- **顶栏**：56px（Linear `top-nav` 规范），底色用 canvas 而非 surface-1。
- **侧边栏**：196px / 收起 56px；导航项 36px 高、8px 圆角，hover 用 `--card-2`。
- **卡片**：`--card` 底 + 1px hairline + 12px 圆角；hover 只把边框提到 `--border-strong`。
- **按钮**：主按钮 lavender 填充，hover 切 `--brand-hover`；ghost 按钮透明底 + hairline，hover 用 `--card-2`。
- **输入框**：`--card` 底；聚焦时 `outline:2px solid var(--brand-line)`（Linear 的 2px focus ring）。
- **分段控件**：容器 canvas + hairline；选中项用 `--card-2` 提升，**不填 lavender**（对齐 Linear pricing-tab）。
- **弹层**（会话菜单/toast/tooltip）：`--card-2` 底 + `--border-strong` + `--shadow-pop`。
- **状态徽章**：`--card-2` 底 + hairline + pill；仅成功/警告/错误用语义色。

## 5. 代码高亮

| token | 浅色（Atom One Light） | 深色（One Dark） |
| --- | --- | --- |
| `--tok-kw` | `#a626a4` | `#c678dd` |
| `--tok-str` | `#50a14f` | `#98c379` |
| `--tok-num` | `#986801` | `#d19a66` |
| `--tok-com` | `#a0a1a7` | `#5c6370` |
| `--tok-fn` | `#4078f2` | `#61afef` |

## 6. 改动时的检查清单

- [ ] 新增层级是否用 `--card` / `--card-2`，而不是自己叠 `rgba(0,0,0,.05)`？
- [ ] 有没有在深色下加阴影？（Linear 原则：不加）
- [ ] lavender 是否只出现在品牌/主按钮/聚焦/选中？
- [ ] 圆角是否落在 8 / 12 / 5 / pill 四档内？
- [ ] 新文本是否用 `--text` / `--muted`，避免硬编码颜色？
